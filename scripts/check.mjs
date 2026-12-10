import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function tryExecTrim(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function findGlobalNodeModules() {
  return tryExecTrim("npm", ["root", "-g"]);
}

function findTsc() {
  const envTsc = process.env.TSC_BIN?.trim();
  if (envTsc && existsSync(envTsc)) return envTsc;

  const localTsc = join(root, "node_modules", ".bin", "tsc");
  if (existsSync(localTsc)) return localTsc;

  const whichTsc = tryExecTrim("which", ["tsc"]);
  if (whichTsc && existsSync(whichTsc)) return whichTsc;

  const globalRoot = findGlobalNodeModules();
  if (globalRoot) {
    const candidates = [
      join(globalRoot, "typescript", "bin", "tsc"),
      join(dirname(globalRoot), "bin", "tsc"),
    ];
    for (const cand of candidates) {
      if (existsSync(cand)) return cand;
    }
  }
  return "tsc";
}

function findPiCodingAgentRoot() {
  const localPi = join(root, "node_modules", "@earendil-works", "pi-coding-agent");
  if (existsSync(localPi)) return localPi;

  const whichPi = tryExecTrim("which", ["pi"]);
  if (whichPi) {
    try {
      let cur = dirname(realpathSync(whichPi));
      for (let i = 0; i < 6; i++) {
        if (existsSync(join(cur, "package.json")) && existsSync(join(cur, "dist", "index.d.ts"))) {
          return cur;
        }
        cur = dirname(cur);
      }
    } catch {
      // ignore
    }
  }

  const globalRoot = findGlobalNodeModules();
  const candidates = [
    globalRoot ? join(globalRoot, "@earendil-works", "pi-coding-agent") : "",
    join(homedir(), ".local", "lib", "node_modules", "@earendil-works", "pi-coding-agent"),
  ].filter(Boolean);

  for (const cand of candidates) {
    if (existsSync(join(cand, "dist", "index.d.ts"))) return cand;
  }
  return null;
}

const tscBin = findTsc();
if (existsSync(join(root, "node_modules", "@earendil-works", "pi-coding-agent"))) {
  execFileSync(tscBin, ["-p", join(root, "tsconfig.json")], { stdio: "inherit" });
  process.exit(0);
}

const piRoot = findPiCodingAgentRoot();
if (!piRoot) {
  console.error("Cannot locate @earendil-works/pi-coding-agent types. Run npm install or install pi.");
  process.exit(1);
}

const globalRoot = findGlobalNodeModules();
const envTypeRoots = (process.env.PI_TYPE_ROOTS ?? "")
  .split(delimiter)
  .map((s) => s.trim())
  .filter(Boolean);

const nodeTypesCandidates = [
  ...envTypeRoots,
  join(root, "node_modules", "@types"),
  join(piRoot, "node_modules", "@types"),
  ...(globalRoot ? [join(globalRoot, "@types")] : []),
].filter((p) => existsSync(p));

const paths = {
  "@earendil-works/pi-coding-agent": [join(piRoot, "dist", "index.d.ts")],
  "@earendil-works/pi-ai": [join(piRoot, "node_modules", "@earendil-works", "pi-ai", "dist", "index.d.ts")],
  "@earendil-works/pi-tui": [join(piRoot, "node_modules", "@earendil-works", "pi-tui", "dist", "index.d.ts")],
};
const typeboxDts = join(piRoot, "node_modules", "typebox", "build", "index.d.mts");
if (existsSync(typeboxDts)) {
  paths.typebox = [typeboxDts];
}

const tmpDir = join(tmpdir(), `pi-agy-bridge-tsc-${process.pid}`);
mkdirSync(tmpDir, { recursive: true });
const tmpCfg = join(tmpDir, "tsconfig.json");
try {
  writeFileSync(
    tmpCfg,
    JSON.stringify(
      {
        extends: join(root, "tsconfig.json"),
        compilerOptions: {
          ...(nodeTypesCandidates.length > 0 ? { typeRoots: nodeTypesCandidates } : {}),
          paths,
        },
        include: [
          join(root, "index.ts"),
          join(root, "src", "**", "*.ts"),
          join(root, "test", "**", "*.ts"),
        ],
      },
      null,
      2,
    ),
  );
  execFileSync(tscBin, ["-p", tmpCfg], { stdio: "inherit" });
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
