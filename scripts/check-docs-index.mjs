// Checks that the hand-kept docs indexes agree with the files they list:
// - every docs/adr/NNNN-*.md file has exactly one row in docs/adr/README.md (matched by file
//   name, not number, so a repeated number still checks), and every row names an existing file;
// - every relative link in README.md, docs/README.md and docs/adr/README.md resolves to a
//   file or folder inside the repo, and a linked file isn't empty (zero bytes or only whitespace:
//   a bad merge once emptied a linked README and the link still resolved).
// Run by the `docs` job in .github/workflows/ci.yml. Usage: node scripts/check-docs-index.mjs [root]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ADR_INDEX = 'docs/adr/README.md';
const LINK_FILES = ['README.md', 'docs/README.md', 'docs/adr/README.md'];
const ADR_FILE = /^[0-9].*\.md$/;
const ROW_NUMBER = /^[0-9]+$/;
// Link text may hold one level of nested brackets, as in `[a[0]](x)`.
const INLINE_LINK = /\[(?:[^[\]]|\[[^[\]]*\])*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
// An inline code span: a run of backticks, then anything up to a run of the same length.
const CODE_SPAN = /(?<!`)(`+)(?!`)[^]*?(?<!`)\1(?!`)/g;
// A fence line: three or more backticks or tildes (CommonMark allows up to 3 spaces of indent).
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

// Every problem in the tree, one readable line each. An empty list means the indexes are in step.
export function checkDocsIndex(root) {
  const problems = [];
  // `file:line target` of each link the ADR check already reported, so it is not reported twice.
  const reported = new Set();
  checkAdrIndex(root, problems, reported);
  for (const file of LINK_FILES) checkRelativeLinks(root, file, problems, reported);
  return problems;
}

// Link targets on one line. Code spans are dropped first: a link shown as code is not a link,
// and a code span inside link text (``[`a[0]`](x)``) must not hide the link.
function linkTargets(text) {
  return [...text.replace(CODE_SPAN, '').matchAll(INLINE_LINK)].map((match) => match[1]);
}

// Resolves a link target to a path on disk, or null when it is not a relative link we check.
// Absolute-path links resolve from the repo root; anything escaping the repo is not resolvable.
function resolveTarget(root, fromDir, target) {
  let decoded;
  try {
    decoded = decodeURIComponent(target.split('#')[0]);
  } catch {
    return null;
  }
  const resolved = decoded.startsWith('/') ? path.join(root, decoded) : path.resolve(fromDir, decoded);
  const rel = path.relative(root, resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return resolved;
}

function checkAdrIndex(root, problems, reported) {
  const indexPath = path.join(root, ADR_INDEX);
  const adrDir = path.join(root, 'docs/adr');
  if (!existsSync(indexPath)) {
    problems.push(`${ADR_INDEX}: file missing`);
    return;
  }
  const adrFiles = existsSync(adrDir) ? readdirSync(adrDir).filter((name) => ADR_FILE.test(name)) : [];

  const rowsByFile = new Map();
  readFileSync(indexPath, 'utf8')
    .split('\n')
    .forEach((text, index) => {
      const line = `${ADR_INDEX}:${index + 1}`;
      const cells = text.trimStart().startsWith('|') ? text.split('|') : [];
      if (cells.length < 3 || !ROW_NUMBER.test(cells[1].trim())) return;

      const [target] = linkTargets(text);
      if (target === undefined) {
        problems.push(`${line}: row has no link`);
        return;
      }
      const resolved = resolveTarget(root, adrDir, target);
      if (resolved === null || !existsSync(resolved)) {
        problems.push(`${line}: row names missing file ${target}`);
        reported.add(`${line} ${target}`);
        return;
      }
      const name = path.relative(adrDir, resolved);
      rowsByFile.set(name, (rowsByFile.get(name) ?? 0) + 1);
    });

  for (const name of adrFiles) {
    const rows = rowsByFile.get(name) ?? 0;
    if (rows === 0) problems.push(`docs/adr/${name}: missing row in ${ADR_INDEX}`);
    else if (rows > 1) problems.push(`${ADR_INDEX}: duplicate row (${rows}) for ${name}`);
  }
}

// A file with nothing but whitespace in it. Folders are never empty files.
function isEmptyFile(filePath) {
  return statSync(filePath).isFile() && readFileSync(filePath, 'utf8').trim() === '';
}

function checkRelativeLinks(root, file, problems, reported) {
  const filePath = path.join(root, file);
  if (!existsSync(filePath)) {
    problems.push(`${file}: file missing`);
    return;
  }
  const fromDir = path.dirname(filePath);
  // The open fence's marker (e.g. "```" or "~~~~"), or null outside a fenced block. Only a run
  // of the same character, at least as long, closes it.
  let fence = null;
  readFileSync(filePath, 'utf8')
    .split('\n')
    .forEach((text, index) => {
      const marker = FENCE.exec(text)?.[1];
      if (fence === null && marker !== undefined) {
        fence = marker;
        return;
      }
      if (fence !== null) {
        const closes =
          marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length && text.trim() === marker;
        if (closes) fence = null;
        return;
      }
      for (const target of linkTargets(text)) {
        // Only plain relative links: skip URLs and mailto:, same-page anchors, and <angle> forms.
        if (target.startsWith('#') || target.startsWith('<') || SCHEME.test(target)) continue;
        const resolved = resolveTarget(root, fromDir, target);
        if (resolved !== null && existsSync(resolved)) {
          if (isEmptyFile(resolved)) problems.push(`${file}:${index + 1}: link to empty file ${target}`);
          continue;
        }
        if (reported.has(`${file}:${index + 1} ${target}`)) continue;
        problems.push(`${file}:${index + 1}: broken link ${target}`);
      }
    });
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const problems = checkDocsIndex(root);
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error(`${problems.length} docs index problem(s)`);
    process.exit(1);
  }
  console.log('docs indexes OK');
}
