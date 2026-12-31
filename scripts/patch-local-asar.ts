/**
 * 将当前仓库编译出的 out/ 热更新进本地已安装的 SPlayer-Next resources/app.asar。
 *
 * 安全机制：
 * 1. 自动检查 Electron EnableEmbeddedAsarIntegrityValidation Fuse，若上游未来开启则拒绝热更并提示完整打包。
 * 2. 自动识别当前 app.asar 是否为官方原版（不含定制标记）；若是新装/刚更新的官方版，自动刷新 app.asar.bak 备份，
 *    避免误用旧版本 .bak 导致 node_modules / package.json 版本回退。
 * 3. 100% 字节级保留官方原版 app.asar 中的 package.json、node_modules、public 以及全部 app.asar.unpacked 标记，
 *    仅替换 out/，并对全部打包文件逐一重新计算并校验 SHA-256 完整性。
 *
 * 用法：
 *   corepack pnpm exec tsx scripts/patch-local-asar.ts [--install-dir "E:\Music\SPlayer-Next"] [--out-dir "./out"]
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const BLOCK_SIZE = 4 * 1024 * 1024;
const FUSE_SENTINEL = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
const CUSTOM_MARKER = "theme:setWindowMaterial";

interface AsarIntegrity {
  algorithm: "SHA256";
  hash: string;
  blockSize: number;
  blocks: string[];
}

interface AsarNode {
  files?: Record<string, AsarNode>;
  size?: number;
  offset?: string;
  unpacked?: boolean;
  link?: string;
  executable?: boolean;
  integrity?: AsarIntegrity;
}

interface ParsedAsar {
  raw: Buffer;
  header: AsarNode;
  dataOffset: number;
}

const parseArgs = (argv: string[]): { installDir: string; outDir: string } => {
  let installDir = "E:\\Music\\SPlayer-Next";
  let outDir = path.resolve(process.cwd(), "out");
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--install-dir" && argv[i + 1]) {
      installDir = path.resolve(argv[++i]);
    } else if (argv[i] === "--out-dir" && argv[i + 1]) {
      outDir = path.resolve(argv[++i]);
    }
  }
  return { installDir, outDir };
};

const computeIntegrity = (buf: Buffer): AsarIntegrity => {
  const hash = crypto.createHash("sha256").update(buf).digest("hex");
  const blocks: string[] = [];
  if (buf.length === 0) {
    blocks.push(hash);
  } else {
    for (let i = 0; i < buf.length; i += BLOCK_SIZE) {
      blocks.push(
        crypto
          .createHash("sha256")
          .update(buf.subarray(i, i + BLOCK_SIZE))
          .digest("hex"),
      );
    }
  }
  return { algorithm: "SHA256", hash, blockSize: BLOCK_SIZE, blocks };
};

const readAsar = (filePath: string): ParsedAsar => {
  const raw = fs.readFileSync(filePath);
  const picklePayloadSize = raw.readUInt32LE(4);
  const headerStrLen = raw.readUInt32LE(12);
  const headerJson = raw.subarray(16, 16 + headerStrLen).toString("utf8");
  const header = JSON.parse(headerJson) as AsarNode;
  const dataOffset = 8 + picklePayloadSize;
  return { raw, header, dataOffset };
};

const readAsarText = (asar: ParsedAsar, entry: AsarNode): string => {
  const off = Number(entry.offset ?? 0);
  const size = entry.size ?? 0;
  return asar.raw.subarray(asar.dataOffset + off, asar.dataOffset + off + size).toString("utf8");
};

const writeAsar = (header: AsarNode, payloads: Buffer[], outPath: string): void => {
  const jsonBuf = Buffer.from(JSON.stringify(header), "utf8");
  const alignedJsonLen = (jsonBuf.length + 3) & ~3;
  const headerPicklePayloadSize = 4 + alignedJsonLen;
  const outerPicklePayloadSize = 4 + headerPicklePayloadSize;
  const prefix = Buffer.alloc(16 + alignedJsonLen, 0);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(outerPicklePayloadSize, 4);
  prefix.writeUInt32LE(headerPicklePayloadSize, 8);
  prefix.writeUInt32LE(jsonBuf.length, 12);
  jsonBuf.copy(prefix, 16);

  const fd = fs.openSync(outPath, "w");
  try {
    fs.writeSync(fd, prefix);
    for (const chunk of payloads) {
      if (chunk.length > 0) fs.writeSync(fd, chunk);
    }
  } finally {
    fs.closeSync(fd);
  }
};

const checkElectronFuse = (exePath: string): void => {
  if (!fs.existsSync(exePath)) return;
  const exeBuf = fs.readFileSync(exePath);
  const idx = exeBuf.indexOf(FUSE_SENTINEL);
  if (idx === -1) return;
  const count = exeBuf[idx + FUSE_SENTINEL.length + 1];
  const fuses = exeBuf
    .subarray(idx + FUSE_SENTINEL.length + 2, idx + FUSE_SENTINEL.length + 2 + count)
    .toString("ascii");
  // Fuse index 4 = EnableEmbeddedAsarIntegrityValidation
  if (fuses[4] === "1") {
    throw new Error(
      `目标可执行文件已开启 EnableEmbeddedAsarIntegrityValidation Fuse (${fuses})，不能热更 app.asar，请改用 pnpm build:win 完整打包。`,
    );
  }
};

const isPatchedAsar = (asar: ParsedAsar): boolean => {
  const mainEntry = asar.header.files?.out?.files?.main?.files?.["index.js"];
  if (!mainEntry || mainEntry.unpacked) return false;
  return readAsarText(asar, mainEntry).includes(CUSTOM_MARKER);
};

const { installDir, outDir } = parseArgs(process.argv);
const exePath = path.join(installDir, "SPlayer-Next.exe");
const asarPath = path.join(installDir, "resources", "app.asar");
const bakPath = path.join(installDir, "resources", "app.asar.bak");
const tmpPath = path.join(installDir, "resources", "app.asar.new");

if (!fs.existsSync(asarPath)) {
  throw new Error(`找不到目标 app.asar: ${asarPath}`);
}
if (!fs.existsSync(path.join(outDir, "main", "index.js"))) {
  throw new Error(`找不到构建产物 ${outDir}/main/index.js，请先执行 electron-vite build`);
}

checkElectronFuse(exePath);

const currentAsar = readAsar(asarPath);
const currentPkgEntry = currentAsar.header.files?.["package.json"];
if (!currentPkgEntry) throw new Error("原 app.asar 缺少 package.json");
const currentPkg = JSON.parse(readAsarText(currentAsar, currentPkgEntry)) as { version?: string };
const currentPatched = isPatchedAsar(currentAsar);

if (!currentPatched) {
  fs.copyFileSync(asarPath, bakPath);
  console.log(`[patch] 检测到官方原版 app.asar (${currentPkg.version})，已更新备份 -> ${bakPath}`);
} else if (!fs.existsSync(bakPath)) {
  throw new Error(`当前 app.asar 已经过定制且缺少官方备份 ${bakPath}，无法安全重建。`);
} else {
  console.log(`[patch] 复用现有官方备份: ${bakPath}`);
}

const orig = readAsar(bakPath);
const payloads: Buffer[] = [];
let currentOffset = 0;

const clonePreservedNode = (node: AsarNode): AsarNode => {
  if (node.files) {
    const out: Record<string, AsarNode> = {};
    for (const [k, v] of Object.entries(node.files)) {
      out[k] = clonePreservedNode(v);
    }
    return { files: out };
  }
  if (node.link || node.unpacked) {
    return { ...node };
  }
  const oldOff = Number(node.offset ?? 0);
  const size = node.size ?? 0;
  const slice = orig.raw.subarray(orig.dataOffset + oldOff, orig.dataOffset + oldOff + size);
  const entry: AsarNode = { ...node, size, offset: String(currentOffset) };
  payloads.push(slice);
  currentOffset += size;
  return entry;
};

const buildDirNode = (dirPath: string): AsarNode => {
  const out: Record<string, AsarNode> = {};
  const entries = fs
    .readdirSync(dirPath, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const dirent of entries) {
    const full = path.join(dirPath, dirent.name);
    if (dirent.isDirectory()) {
      out[dirent.name] = buildDirNode(full);
    } else if (dirent.isFile()) {
      const buf = fs.readFileSync(full);
      out[dirent.name] = {
        size: buf.length,
        offset: String(currentOffset),
        integrity: computeIntegrity(buf),
      };
      payloads.push(buf);
      currentOffset += buf.length;
    }
  }
  return { files: out };
};

const newHeaderFiles: Record<string, AsarNode> = {};
for (const [k, v] of Object.entries(orig.header.files ?? {})) {
  newHeaderFiles[k] = k === "out" ? buildDirNode(outDir) : clonePreservedNode(v);
}

writeAsar({ files: newHeaderFiles }, payloads, tmpPath);

// 完整性与关键定制符号校验
const verified = readAsar(tmpPath);
let packedCount = 0;
let unpackedCount = 0;
let outCount = 0;

const verifyTree = (node: AsarNode, prefix = ""): void => {
  if (node.files) {
    for (const [k, v] of Object.entries(node.files)) {
      verifyTree(v, prefix ? `${prefix}/${k}` : k);
    }
    return;
  }
  if (node.link) return;
  if (node.unpacked) {
    unpackedCount++;
    return;
  }
  packedCount++;
  if (prefix.startsWith("out/")) outCount++;
  const off = Number(node.offset ?? 0);
  const size = node.size ?? 0;
  const data = verified.raw.subarray(verified.dataOffset + off, verified.dataOffset + off + size);
  if (data.length !== size) {
    throw new Error(`Size mismatch for ${prefix}: got ${data.length}, expected ${size}`);
  }
  if (node.integrity?.hash) {
    const actualHash = crypto.createHash("sha256").update(data).digest("hex");
    if (actualHash !== node.integrity.hash) {
      throw new Error(`SHA256 mismatch for ${prefix}`);
    }
  }
};
verifyTree(verified.header);

const collectTextByExt = (node: AsarNode | undefined, ext: string): string => {
  if (!node?.files) return "";
  let combined = "";
  for (const [name, child] of Object.entries(node.files)) {
    if (child.files) {
      combined += collectTextByExt(child, ext);
    } else if (!child.unpacked && !child.link && name.endsWith(ext)) {
      combined += "\n" + readAsarText(verified, child);
    }
  }
  return combined;
};

const mainJs = collectTextByExt(verified.header.files?.out?.files?.main, ".js");
if (!mainJs) throw new Error("新 app.asar 缺少 out/main/*.js");
const hasMaterial =
  mainJs.includes("setBackgroundMaterial") &&
  mainJs.includes("tabbed") &&
  mainJs.includes("acrylic");
const hasThemeSync = mainJs.includes("theme:setNativeSource") && mainJs.includes(CUSTOM_MARKER);
const hasSimiSong = mainJs.includes("/api/v1/discovery/simiSong");
const hasMcpPlaylist =
  mainJs.includes("netease_list_playlists") && mainJs.includes("netease_add_tracks_to_playlist");
if (!hasMaterial || !hasThemeSync || !hasSimiSong || !hasMcpPlaylist) {
  throw new Error(
    `定制符号缺失: material=${hasMaterial}, themeSync=${hasThemeSync}, simiSong=${hasSimiSong}, mcpPlaylist=${hasMcpPlaylist}`,
  );
}

const pkgEntry = verified.header.files?.["package.json"];
const pkgJson = pkgEntry
  ? (JSON.parse(readAsarText(verified, pkgEntry)) as { version?: string })
  : {};
fs.renameSync(tmpPath, asarPath);

console.log(
  `[patch] SUCCESS! 已更新 ${asarPath} (${verified.raw.length} bytes) | version=${pkgJson.version} | packed=${packedCount} (out=${outCount}) | unpacked=${unpackedCount}`,
);
