import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skillsRoot = path.join(repoRoot, "skills");
const errors = [];

function fail(msg) {
  errors.push(msg);
}

function parseFrontmatter(content, filePath) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match) {
    fail(`${filePath}: missing YAML frontmatter block`);
    return {};
  }
  const fields = {};
  for (const rawLine of match[1].split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    fields[key] = val;
  }
  return fields;
}

function collectMarkdownFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectMarkdownFiles(full));
    } else if (entry.name.endsWith(".md")) {
      out.push(full);
    }
  }
  return out;
}

// 1. Validate every skill folder under skills/
if (!fs.existsSync(skillsRoot)) {
  fail("skills/ directory does not exist");
} else {
  const skillDirs = fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory());

  if (skillDirs.length === 0) {
    fail("skills/ directory contains no skill folders");
  }

  for (const dir of skillDirs) {
    const skillDir = path.join(skillsRoot, dir.name);
    const skillMdPath = path.join(skillDir, "SKILL.md");
    const relSkillMd = path.relative(repoRoot, skillMdPath);

    if (!fs.existsSync(skillMdPath)) {
      fail(`${relSkillMd}: missing SKILL.md`);
      continue;
    }

    const content = fs.readFileSync(skillMdPath, "utf8");
    const fm = parseFrontmatter(content, relSkillMd);

    if (!fm.name) {
      fail(`${relSkillMd}: frontmatter missing 'name'`);
    } else {
      if (fm.name !== dir.name) {
        fail(`${relSkillMd}: frontmatter name '${fm.name}' does not match directory '${dir.name}'`);
      }
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(fm.name) || fm.name.length > 64) {
        fail(`${relSkillMd}: frontmatter name '${fm.name}' must be lowercase kebab-case (<=64 chars)`);
      }
    }

    if (!fm.description) {
      fail(`${relSkillMd}: frontmatter missing 'description'`);
    } else if (fm.description.length > 1024) {
      fail(`${relSkillMd}: frontmatter description exceeds 1024 characters`);
    }

    // 2. Validate relative markdown links inside every markdown file in the skill
    for (const mdFile of collectMarkdownFiles(skillDir)) {
      const mdText = fs.readFileSync(mdFile, "utf8");
      const relMd = path.relative(repoRoot, mdFile);
      for (const match of mdText.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
        const target = match[1].split("#")[0].trim();
        if (!target || /^(https?:|mailto:|#)/.test(target)) continue;
        const resolved = path.resolve(path.dirname(mdFile), target);
        if (!fs.existsSync(resolved)) {
          fail(`${relMd}: broken relative link '${target}'`);
        }
      }
    }
  }
}

// 3. Validate raw GitHub kickstart URLs resolve to real files in this repo
const rawUrlPrefix = "https://raw.githubusercontent.com/scriptonist/open-artifacts/main/";
const filesToScanForRawUrls = [
  path.join(repoRoot, "README.md"),
  path.join(repoRoot, "docs/AGENT_SETUP.md"),
  path.join(repoRoot, "apps/web/src/components/DashboardPage.tsx"),
  ...(fs.existsSync(skillsRoot) ? collectMarkdownFiles(skillsRoot) : [])
];

for (const filePath of filesToScanForRawUrls) {
  if (!fs.existsSync(filePath)) continue;
  const text = fs.readFileSync(filePath, "utf8");
  const rel = path.relative(repoRoot, filePath);
  for (const match of text.matchAll(
    /https:\/\/raw\.githubusercontent\.com\/scriptonist\/open-artifacts\/main\/([A-Za-z0-9._/-]+)/g
  )) {
    const repoRel = match[1].replace(/[.,;:`'")]+$/, "");
    if (!fs.existsSync(path.join(repoRoot, repoRel))) {
      fail(`${rel}: raw GitHub URL points to missing path '${rawUrlPrefix}${repoRel}'`);
    }
  }
}

// 4. Verify MCP tool names documented in skills/open-artifacts/SKILL.md match packages/mcp/src/index.ts
const mcpSrc = fs.readFileSync(path.join(repoRoot, "packages/mcp/src/index.ts"), "utf8");
const registeredMcpTools = new Set(
  [...mcpSrc.matchAll(/server\.tool\(\s*"([a-z0-9_]+)"/g)].map((m) => m[1])
);
const oaSkillPath = path.join(skillsRoot, "open-artifacts/SKILL.md");
if (fs.existsSync(oaSkillPath)) {
  const oaSkillText = fs.readFileSync(oaSkillPath, "utf8");
  const mcpSection = oaSkillText.match(/### MCP tools([\s\S]*?)(?:\n### |\n## |$)/)?.[1] ?? "";
  for (const match of mcpSection.matchAll(/`([a-z]+_[a-z_]+)`/g)) {
    const toolName = match[1];
    if (!registeredMcpTools.has(toolName)) {
      fail(`skills/open-artifacts/SKILL.md: MCP tool '${toolName}' not found in packages/mcp/src/index.ts`);
    }
  }
}

// 5. Verify oa CLI subcommands invoked in skills/open-artifacts/*.md match cli/crates/oa-cli/src/cli.rs
const cliSrc = fs.readFileSync(path.join(repoRoot, "cli/crates/oa-cli/src/cli.rs"), "utf8");
const commandsEnum = cliSrc.match(/pub enum Commands\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
const cliSubcommands = new Set(
  [...commandsEnum.matchAll(/^\s+([A-Z][A-Za-z0-9]*)\(/gm)].map((m) => m[1].toLowerCase())
);
if (fs.existsSync(path.join(skillsRoot, "open-artifacts"))) {
  for (const mdFile of collectMarkdownFiles(path.join(skillsRoot, "open-artifacts"))) {
    const text = fs.readFileSync(mdFile, "utf8");
    const rel = path.relative(repoRoot, mdFile);
    for (const block of text.matchAll(/```bash\r?\n([\s\S]*?)```/g)) {
      for (const match of block[1].matchAll(/(?:^|[|&;\s])oa\s+([a-z][a-z0-9-]*)/gm)) {
        const sub = match[1];
        if (!cliSubcommands.has(sub)) {
          fail(`${rel}: 'oa ${sub}' is not a valid subcommand in cli/crates/oa-cli/src/cli.rs`);
        }
      }
    }
  }
}

if (errors.length > 0) {
  console.error("Skill validation failed:");
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `Skills validated OK (${registeredMcpTools.size} MCP tools, ${cliSubcommands.size} oa subcommands checked).`
);
