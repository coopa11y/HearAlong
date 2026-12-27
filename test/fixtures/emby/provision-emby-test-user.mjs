import { randomBytes } from "node:crypto";
import { link, lstat, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

function required(name) {
  const value = process.env[name]?.trim();
  if (!value || /[\r\n]/.test(value)) throw new Error(`${name} is required and must be on one line.`);
  return value;
}

async function statePath(filename) {
  const target = path.resolve(filename);
  const parent = path.dirname(target);
  if ((await realpath(parent)) !== parent) throw new Error("Use a direct, private state directory.");
  const info = await stat(parent);
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o022))) {
    throw new Error("Fixture state directory must be owned by the operator and not writable by others.");
  }
  return target;
}

async function readPrivateState(filename) {
  const info = await lstat(filename).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (
    info &&
    (!info.isFile() ||
      info.nlink !== 1 ||
      info.size > 8192 ||
      (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077)))
  ) {
    throw new Error("Fixture credential state must be a small, regular, private file.");
  }
  return info ? await readFile(filename, "utf8") : null;
}

async function readBoundState(filename) {
  const content = await readPrivateState(filename);
  return content !== null
    ? Object.fromEntries(
        content
          .trim()
          .split(/\r?\n/)
          .map(line => {
            const separator = line.indexOf("=");
            return [line.slice(0, separator), line.slice(separator + 1)];
          }),
      )
    : null;
}

const stableId = value => typeof value === "string" && /^[\w-]{1,128}$/.test(value);
const unknownCreation =
  "An earlier fixture creation did not durably record an ID. Inspect the provider audit log and recover manually; do not adopt an account by name.";

async function publishState(filename, text, replace = false) {
  const temporary = path.join(path.dirname(filename), `.fixture-state-${randomBytes(16).toString("hex")}`);
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(text);
      await file.sync();
    } finally {
      await file.close();
    }
    if (replace) await rename(temporary, filename);
    else await link(temporary, filename);
    if (process.platform !== "win32") {
      const directory = await open(path.dirname(filename), "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

function inspectPending(content, binding) {
  const pending = JSON.parse(content);
  if (pending?.version !== 1 || JSON.stringify(pending.binding) !== JSON.stringify(binding)) {
    throw new Error("The pending fixture does not match this server, user, device, or folder set.");
  }
  if (!stableId(pending.id) || typeof pending.password !== "string" || !/^[\w-]{32}$/.test(pending.password)) {
    throw new Error(unknownCreation);
  }
  return pending;
}

async function verifyBoundAccount(request, state, serverId, userName, deviceId) {
  if (
    state.EMBY_TEST_SERVER_ID !== serverId ||
    state.EMBY_TEST_USERNAME !== userName ||
    !state.EMBY_TEST_PASSWORD ||
    !stableId(state.EMBY_TEST_USER_ID) ||
    state.EMBY_TEST_DEVICE_ID !== deviceId
  ) {
    throw new Error("Fixture state is unbound or does not match this server, user, or device. Review it manually.");
  }
  const current = await request(`/Users/${encodeURIComponent(state.EMBY_TEST_USER_ID)}`);
  if (
    current?.Id !== state.EMBY_TEST_USER_ID ||
    current.Name !== userName ||
    current.Policy?.IsAdministrator !== false
  ) {
    throw new Error("The bound fixture account could not be verified; no accounts were changed.");
  }
  return { userId: current.Id, created: false };
}

export async function provisionFixture({ request, stateFile, userName, folderIds, deviceId }) {
  const filename = await statePath(stateFile);
  const pendingPath = `${filename}.fixture-pending`;
  if (
    !folderIds.length ||
    !stableId(deviceId) ||
    [userName, ...folderIds].some(value => !value || /[\r\n]/.test(value))
  ) {
    throw new Error("Supply an explicit fixture name, dedicated folder IDs and device ID.");
  }
  const state = await readBoundState(filename);
  const server = await request("/System/Info");
  if (!stableId(server?.Id)) throw new Error("Emby did not return its stable server ID.");
  if (state) return verifyBoundAccount(request, state, server.Id, userName, deviceId);
  const post = (route, value) => request(route, { method: "POST", body: JSON.stringify(value) });
  const binding = { serverId: server.Id, userName, folderIds: [...new Set(folderIds)].sort(), deviceId };
  const prior = await readPrivateState(pendingPath);
  let pending;
  if (prior) pending = inspectPending(prior, binding);
  else {
    const users = await request("/Users/Query");
    if (
      !Array.isArray(users?.Items) ||
      users.Items.some(candidate => candidate.Name?.toLowerCase() === userName.toLowerCase())
    ) {
      throw new Error(
        "A matching name already exists or users could not be verified; recover the fixture state manually.",
      );
    }
    await publishState(pendingPath, JSON.stringify({ version: 1, binding }));
    const created = await post("/Users/New", { Name: userName });
    if (!stableId(created?.Id) || users.Items.some(candidate => candidate.Id === created.Id))
      throw new Error(unknownCreation);
    pending = { version: 1, binding, id: created.Id, password: randomBytes(24).toString("base64url") };
    await publishState(pendingPath, JSON.stringify(pending), true);
  }
  const route = `/Users/${encodeURIComponent(pending.id)}`;
  const user = await request(route);
  if (user?.Id !== pending.id || user.Name !== userName || user.Policy?.IsAdministrator !== false) {
    throw new Error("The created fixture identity could not be verified; no password or policy was changed.");
  }
  await post(`${route}/Policy`, {
    ...user.Policy,
    IsAdministrator: false,
    IsHidden: true,
    EnableMediaPlayback: true,
    EnableRemoteControlOfOtherUsers: false,
    EnableSharedDeviceControl: false,
    EnableAllFolders: false,
    EnabledFolders: folderIds,
    EnableAllDevices: false,
    EnabledDevices: [deviceId],
    EnableContentDeletion: false,
    EnableContentDeletionFromFolders: [],
    EnableContentDownloading: false,
    EnableAllChannels: false,
    EnabledChannels: [],
    EnableLiveTvManagement: false,
    EnableLiveTvAccess: false,
    EnablePublicSharing: false,
    AllowCameraUpload: false,
  });
  const password = pending.password;
  await post(`${route}/Password`, { Id: user.Id, NewPw: password, ResetPassword: false });
  await publishState(
    filename,
    `EMBY_TEST_USERNAME=${userName}\nEMBY_TEST_PASSWORD=${password}\nEMBY_TEST_SERVER_ID=${server.Id}\nEMBY_TEST_USER_ID=${user.Id}\nEMBY_TEST_DEVICE_ID=${deviceId}\n`,
  );
  await rm(pendingPath, { force: true });
  return { userId: user.Id, created: true };
}

async function main() {
  const address = new URL(required("EMBY_URL"));
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname);
  if (
    (address.protocol !== "https:" && !(loopback && address.protocol === "http:")) ||
    address.username ||
    address.password ||
    address.search ||
    address.hash
  ) {
    throw new Error("Use HTTPS or isolated loopback HTTP, without URL credentials.");
  }
  const base = address.toString().replace(/\/$/, "");
  const apiKey = required("EMBY_FIXTURE_PROVISIONING_KEY");
  async function request(route, init = {}) {
    const response = await fetch(`${base}/emby${route}`, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      headers: {
        Accept: "application/json",
        "X-Emby-Token": apiKey,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
    });
    if (!response.ok) throw new Error(`Emby fixture provisioning failed (HTTP ${response.status}).`);
    const body = await response.text();
    return body ? JSON.parse(body) : null;
  }
  const result = await provisionFixture({
    request,
    stateFile: required("EMBY_TEST_STATE_FILE"),
    userName: required("EMBY_TEST_USERNAME"),
    folderIds: required("EMBY_TEST_FOLDER_IDS")
      .split(",")
      .map(id => id.trim())
      .filter(Boolean),
    deviceId: required("EMBY_TEST_DEVICE_ID"),
  });
  console.log(JSON.stringify(result));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
