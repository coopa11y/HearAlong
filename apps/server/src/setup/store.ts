import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { setupSteps } from "@hearalong/shared";
import { applyPersistentRuntime } from "../config.js";
import { companionPathsOverride, primaryPathsOverride } from "../path-overrides.js";
import { preparationPolicy } from "../preparation-roots.js";
import { configuredSetupCode, hashAccountPassword, normalizeSetupCode, setupCode } from "./crypto.js";
import { atomicText, atomicWrite, exists, PublicationSyncError } from "./state-files.js";
import { configLeaseFiles } from "./config-lease.js";
import { missingManagedWorkerTarget, pluginApproved } from "./plugin-policy.js";
import {
  CONFIG_SCHEMA_VERSION,
  emptyConfiguration,
  emptySecrets,
  type StoredConfiguration,
  type StoredSecrets,
} from "./model.js";

interface SetupLogger {
  info(value: string): void;
  warn(value: string): void;
}

const recoveryMessage =
  "HearAlong ownership state is incomplete or inconsistent. Stop the service and recover a trusted configuration and secrets pair offline.";
const readJson = async <T>(filename: string): Promise<T> => JSON.parse(await readFile(filename, "utf8")) as T;
type SetupPair = { configuration: StoredConfiguration; secrets: StoredSecrets };
const statePath = (root: string) => path.join(root, "setup-state.json");

export async function readSetupPair(root: string) {
  try {
    const { configuration, secrets } = await readJson<SetupPair>(statePath(root));
    assertSchema(configuration, "Configuration");
    assertSchema(secrets, "Secrets");
    if (!configuration.generation || configuration.generation !== secrets.generation)
      throw new Error("Generation mismatch.");
    if (
      typeof secrets.ownerPasswordHash !== "string" ||
      typeof secrets.setupCodeHash !== "string" ||
      !/^[a-f0-9]{128}$/i.test(secrets.ownerPasswordHash || secrets.setupCodeHash) ||
      !(secrets.ownerPasswordHash ? secrets.ownerPasswordSalt : secrets.setupCodeSalt)
    )
      throw new Error("Invalid owner state.");
    return { configuration, secrets };
  } catch (cause) {
    throw new Error(recoveryMessage, { cause });
  }
}

function assertSchema(value: { schemaVersion?: number }, filename: string): void {
  if (value.schemaVersion !== CONFIG_SCHEMA_VERSION) {
    throw new Error(`${filename} uses unsupported schema version ${String(value.schemaVersion)}.`);
  }
}

function environmentBootstrap(): { configuration: StoredConfiguration; secrets: StoredSecrets } | null {
  const url = process.env.EMBY_URL?.trim();
  const apiKey = process.env.EMBY_API_KEY?.trim();
  const userId = process.env.EMBY_USER_ID?.trim();
  if (!url || !apiKey || !userId) return null;
  const configuration = emptyConfiguration();
  configuration.setup = { completed: true, currentStep: "review", completedSteps: [...setupSteps] };
  configuration.owner.name = process.env.HEARALONG_OWNER_NAME?.trim() || "Owner";
  configuration.emby.url = url.replace(/\/$/, "");
  configuration.access.userId = userId;
  configuration.access.userName = process.env.HEARALONG_OWNER_NAME?.trim() || "Emby user";
  configuration.companionAudio.source = "separate-library";
  configuration.companionAudio.pathMappings = structuredClone(companionPathsOverride()?.mappings ?? []);
  const secrets = emptySecrets();
  secrets.embyApiKey = apiKey;
  return { configuration, secrets };
}

export class SetupStore {
  readonly root: string;
  readonly statePath: string;
  private readonly claimPath: string;
  configuration = emptyConfiguration();
  secrets = emptySecrets();
  private saveChain = Promise.resolve();
  private publicationFailure?: PublicationSyncError;
  revision = 0;
  private policyChain = Promise.resolve();
  private policyRequest = 0;
  workerPolicyPending = false;

  constructor(root = process.env.HEARALONG_CONFIG_DIR ?? "/config") {
    this.root = path.resolve(root);
    this.statePath = statePath(this.root);
    this.claimPath = path.join(this.root, "setup-code");
  }

  get claimAvailable(): boolean {
    return !this.secrets.ownerPasswordHash && (this.secrets.setupCodeExpiresAt ?? 0) > Date.now();
  }

  async clearClaimFile(): Promise<void> {
    await rm(this.claimPath, { force: true });
  }

  private async rotateClaim(logger: SetupLogger, firstBoot = false): Promise<void> {
    const supplied = firstBoot ? process.env.HEARALONG_SETUP_CODE?.trim() : "";
    const code = supplied ? configuredSetupCode(supplied) : setupCode();
    const digest = await hashAccountPassword(normalizeSetupCode(code));
    this.secrets.setupCodeSalt = digest.salt;
    this.secrets.setupCodeHash = digest.hash;
    this.secrets.setupCodeExpiresAt = Date.now() + 30 * 60_000;
    await this.save();
    await atomicText(this.claimPath, `${code}\n`);
    logger.info(
      "First-run claim code is available in the private setup-code file in the configuration directory; it expires in 30 minutes.",
    );
  }

  async initialize(logger: SetupLogger): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    if (await exists(this.statePath)) {
      const { configuration, secrets } = await readSetupPair(this.root);
      this.configuration = configuration;
      this.secrets = secrets;
      const createdSessionKey = !this.secrets.ownerSessionSigningKey;
      const createdPlexKey = !this.secrets.plexProfileEncryptionKey;
      if (createdSessionKey) this.secrets.ownerSessionSigningKey = randomBytes(32).toString("base64url");
      if (createdPlexKey) this.secrets.plexProfileEncryptionKey = randomBytes(32).toString("base64url");
      if (!secrets.ownerPasswordHash && (!this.claimAvailable || !(await exists(this.claimPath))))
        await this.rotateClaim(logger);
      else if (createdSessionKey || createdPlexKey) await this.save();
      if (secrets.ownerPasswordHash) await this.clearClaimFile();
    } else {
      if ((await readdir(this.root)).some(name => !configLeaseFiles.has(name))) throw new Error(recoveryMessage);
      const bootstrap = environmentBootstrap();
      if (bootstrap) {
        this.configuration = bootstrap.configuration;
        this.secrets = bootstrap.secrets;
        logger.info("Bootstrapped persistent configuration from environment variables.");
      }
      this.secrets.ownerSessionSigningKey = randomBytes(32).toString("base64url");
      this.secrets.plexProfileEncryptionKey = randomBytes(32).toString("base64url");
      await this.rotateClaim(logger, true);
    }
    this.applyRuntime();
    const initialized = path.join(this.root, "setup-initialized");
    if (!(await exists(initialized))) await atomicText(initialized, "1\n");
    await this.reconcileWorkerPolicy();
    if (this.workerPolicyPending) logger.warn("Worker policy update pending. HearAlong will retry automatically.");
  }

  async save(): Promise<void> {
    await this.update(() => {});
  }

  async update(change: (draft: SetupPair) => void, guard = () => {}): Promise<void> {
    const next = this.saveChain.then(async () => {
      // A published but unconfirmed generation must not be overwritten by
      // another edit based on the previous in-memory configuration.
      if (this.publicationFailure) throw this.publicationFailure;
      guard();
      const generation = randomUUID();
      const candidate = {
        configuration: { ...structuredClone(this.configuration), generation },
        secrets: { ...structuredClone(this.secrets), generation },
      };
      change(candidate);
      await atomicWrite(this.statePath, candidate, 0o600, guard);
      this.configuration = candidate.configuration;
      this.secrets = candidate.secrets;
      this.revision++;
    });
    this.saveChain = next.catch(error => {
      if (error instanceof PublicationSyncError) this.publicationFailure = error;
    });
    return next;
  }

  // setup-state.json is the durable desired generation. Reconcile only its
  // worker projection after commit and on every boot, never replay the edit.
  async reconcileWorkerPolicy(): Promise<void> {
    const request = ++this.policyRequest;
    this.workerPolicyPending = true;
    try {
      if (missingManagedWorkerTarget() && (await pluginApproved("preparation"))) return;
      await this.publishWorkerPolicy();
      if (request === this.policyRequest) this.workerPolicyPending = false;
    } catch {
      // The previous atomic policy remains in effect. The admin sees "pending".
    }
  }

  waitForPolicyWrites(): Promise<void> {
    return this.policyChain;
  }

  async publishWorkerPolicy(disable = false): Promise<void> {
    const filename = process.env.HEARALONG_WORKER_POLICY_FILE;
    if (!filename?.trim()) return;
    const { minimumConfidence, preparationTrack } = this.configuration.companionAudio;
    const arrIntegration = { ...this.configuration.arrIntegration, minimumConfidence };
    const receiptMappings = (primaryPathsOverride()?.mappings ?? this.configuration.mediaPaths).map(mapping => ({
      canonicalRoot: mapping.embyPath,
      outputGroup: mapping.alignedAudioGroup?.trim() || path.posix.basename(mapping.embyPath),
    }));
    const policy = {
      ...arrIntegration,
      enabled: false,
      automaticRepair: false,
      replaceUnhealthyPrimary: false,
      sourcePolicy: "keep",
      receiptMappings,
    };
    const track = preparationTrack ?? { language: "eng", kind: "description" };
    const paths = primaryPathsOverride()?.mappings ?? this.configuration.mediaPaths;
    const preparation = {
      minimumConfidence,
      processingDevice: "cpu",
      track,
      ...preparationPolicy([...paths, ...(this.configuration.mediaServers ?? []).flatMap(server => server.mediaPaths)]),
    };
    const next = this.policyChain.then(async () => {
      const previous = await readJson<{
        version?: number;
        revision?: string;
        arrIntegration?: unknown;
        preparation?: unknown;
      }>(filename).catch(() => undefined);
      if (
        !disable &&
        previous?.version === 2 &&
        previous.revision &&
        JSON.stringify(previous.arrIntegration) === JSON.stringify(policy) &&
        JSON.stringify(previous.preparation) === JSON.stringify(preparation)
      )
        return;
      await atomicWrite(filename, { version: 2, revision: randomUUID(), arrIntegration: policy, preparation }, 0o640);
    });
    this.policyChain = next.catch(() => undefined);
    await next;
  }

  applyRuntime(): void {
    const access = this.configuration.access;
    applyPersistentRuntime({
      setupComplete: this.configuration.setup.completed,
      mediaProvider: this.configuration.emby.provider ?? "emby",
      mediaServerId: this.configuration.emby.serverId ?? "",
      embyUrl: this.configuration.emby.url,
      embyApiKey: this.secrets.embyApiKey,
      embyUserId: access.userId,
      allowedPlaybackDevices: access.allowAllDevices
        ? null
        : new Set(access.deviceSelectionVersion === 1 ? access.allowedDevices : []),
      mediaPathMappings: this.configuration.mediaPaths,
      companionAudioSource: this.configuration.companionAudio.source,
      companionAudioSources: this.configuration.companionAudio.sources,
      companionAudioPathMappings: this.configuration.companionAudio.pathMappings,
      preparationMinimumConfidence: this.configuration.companionAudio.minimumConfidence,
    });
  }
}
