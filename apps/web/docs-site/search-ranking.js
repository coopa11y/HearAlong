const stopWords = new Set(
  "a about an and are but can do does for from how i in is it me my of on or please the thing things to turn what when where which with you your".split(
    " ",
  ),
);
const articlePath = /^\.\/[a-z0-9][a-z0-9.-]*\.html$/;
const sectionId = /^[\p{L}\p{M}\p{N}_-]+$/u;
const developerIntent =
  /\b(?:develop(?:er|ment)?|build from source|fixture|harness|benchmark|regression|unit test|test matrix|ci|pytest|contribut\w*|release|publish|source export)\b/i;

function tokenize(value) {
  const normalized = value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]s\b/g, "");
  const words = (normalized.match(/[\p{L}\p{N}_]+/gu) ?? []).filter(word => !stopWords.has(word));
  return words.map(word => {
    if (/^sync(?:ed|ing|s|hroniz(?:ed|ation))$/.test(word)) return "sync";
    if (word === "automatically") return "automatic";
    if (word.length > 5 && word.endsWith("ies")) return word.slice(0, -3) + "y";
    return word.length > 4 && /[^siu]s$/.test(word) ? word.slice(0, -1) : word;
  });
}

function normalizeQuery(query) {
  return query
    .trim()
    .toLowerCase()
    .replace(/\s+(?:docs?|documentation|guide)\??$/, "")
    .replace(/\b(does|do|is|are|did|was|were|could|should|would)n['’]t\b/g, "$1 not")
    .replace(/\bunsynced\b/g, "out of sync")
    .replace(/\b(?:described audio|descriptive audio|audio described)\b/g, "audio description")
    .replace(/^ad(?=$|\s+(?:track|audio|playback)\b)/, "audio description");
}

function passageDocuments(rows) {
  return rows
    .filter(row => articlePath.test(row.href))
    .flatMap(row =>
      (row.passages ?? [{ blocks: [row.text ?? ""] }]).map(passage => ({
        href: row.href,
        title: row.title,
        summary: row.description,
        group: row.group,
        category: row.category,
        anchor: passage.id && sectionId.test(passage.id) ? passage.id : undefined,
        heading: passage.heading ?? "",
        blocks: passage.blocks,
        text: passage.blocks.join(" "),
        topics: passage.topics ?? [],
        keywords: (passage.topics ?? []).join(" "),
      })),
    )
    .map((passage, id) => ({ ...passage, id }));
}

const wordsIn = text => " " + tokenize(text).join(" ") + " ";

function coverage(text, terms) {
  const words = wordsIn(text);
  return terms.filter(term => words.includes(" " + term + " ")).length;
}

function excerpt(blocks, terms, fallback) {
  const best = blocks.reduce(
    (selected, block) => (coverage(block, terms) > coverage(selected, terms) ? block : selected),
    "",
  );
  const text = best || fallback;
  if (text.length <= 175) return text;
  const sample = text.slice(0, 175);
  const boundary = sample.lastIndexOf(" ");
  return sample.slice(0, boundary > 110 ? boundary : 175) + "…";
}

function rankedGuides(matches, documents, terms) {
  const phrase = " " + terms.join(" ") + " ";
  const ranked = matches
    .map(match => {
      const document = documents[match.id];
      const titleMatch = terms.length > 1 && coverage(document.title, terms) === terms.length;
      const intentMatch = terms.length > 1 && document.topics.some(topic => wordsIn(topic) === phrase);
      const headingMatch = terms.length > 1 && coverage(document.heading, terms) === terms.length;
      const bodyPhrase = terms.length > 1 && document.blocks.some(text => wordsIn(text).includes(phrase));
      const boost = headingMatch ? 1.8 : bodyPhrase ? 1.3 : 1;
      return { match, document, priority: intentMatch ? 2 : titleMatch ? 1 : 0, score: match.score * boost };
    })
    .sort((a, b) => b.priority - a.priority || b.score - a.score || a.document.id - b.document.id);
  const guides = new Map();
  for (const result of ranked) {
    if (guides.size >= 8) break;
    if (!result.priority && result.score < ranked[0].score * 0.35) continue;
    if (!guides.has(result.document.href)) guides.set(result.document.href, result);
  }
  return [...guides.values()].map(({ match, document }) => ({
    title: document.title,
    heading: document.anchor ? document.heading : "",
    group: document.group,
    href: document.href + (document.anchor ? "#" + encodeURIComponent(document.anchor) : ""),
    excerpt: excerpt(document.blocks, match.terms, document.summary),
  }));
}

const fuzzyDistance = word => (/^\p{L}{7,}$/u.test(word) ? 2 : /^\p{L}{4,}$/u.test(word) ? 1 : false);

function findMatches(index, documents, normalized, terms, { category, prefix }) {
  const technical = developerIntent.test(normalized);
  const inCategory = match => !category || documents[match.id].category === category;
  const options = {
    filter: inCategory,
    boostDocument: id => (!category && !technical && documents[id].category === "development" ? 0.26 : 1),
  };
  const exact = index.search(normalized, options);
  if (exact.length) return { matches: exact, approximate: false };
  const last = tokenize(normalized).at(-1);
  if (prefix && last?.length >= 2) {
    const partialWord = index.search(normalized, { ...options, prefix: term => term === last });
    if (partialWord.length) return { matches: partialWord, approximate: false };
  }
  const fuzzy = index.search(normalized, {
    ...options,
    fuzzy: fuzzyDistance,
    filter: match => {
      // Allow a short misspelled phrase, but don't rewrite several words in a
      // long question until it happens to match an unrelated guide.
      return (
        inCategory(match) &&
        (terms.length <= 2 || terms.filter(term => match.terms.includes(term)).length >= terms.length - 1)
      );
    },
  });
  if (fuzzy.length) return { matches: fuzzy, approximate: true };
  // A longer question may omit one term from its best answer. Never turn a
  // short or unrelated query into a match on one incidental shared word.
  if (terms.length < 4) return { matches: [], approximate: false };
  const partial = index.search(normalized, {
    ...options,
    combineWith: "OR",
    filter: match => {
      const document = documents[match.id];
      return (
        inCategory(match) &&
        match.queryTerms.length >= Math.max(3, terms.length - 1) &&
        coverage(`${document.heading} ${document.keywords}`, match.queryTerms) >= 2
      );
    },
  });
  return { matches: partial, approximate: partial.length > 0 };
}

export function createDocSearch(rows, MiniSearch) {
  const documents = passageDocuments(rows);
  const index = new MiniSearch({
    fields: ["heading", "title", "summary", "text", "keywords"],
    tokenize,
    searchOptions: { combineWith: "AND", boost: { heading: 8, title: 5, summary: 2, text: 1, keywords: 3 } },
  });
  index.addAll(documents);
  return (query, category = "", { prefix = false } = {}) => {
    const normalized = normalizeQuery(query);
    const terms = [...new Set(tokenize(normalized))];
    if (!terms.length) return { results: [], approximate: false };
    const { matches, approximate } = findMatches(index, documents, normalized, terms, { category, prefix });
    return { results: rankedGuides(matches, documents, terms), approximate };
  };
}
