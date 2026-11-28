import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const output = path.resolve(root, 'artifacts/platform-upgrade-20261117');
const bundle = path.join(output, 'bundle');
const archive = path.join(output, 'platform-upgrade-20261117.zip');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const slash = value => value.split(path.sep).join('/');
const inside = (directory, target) => {
  const relative = path.relative(directory, path.resolve(target));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('UNSAFE_OUTPUT_PATH');
};
inside(root, output);
inside(output, bundle);
inside(output, archive);

const forbiddenDirectories = new Set(['.git', 'node_modules', '.next', 'artifacts', 'test-results', 'playwright-report', 'coverage', '.cache', 'uploads']);
const privateData = new Set(['catalog.json', 'selection-history.json', 'sources-state.json', 'preview-captures.json']);
const platformOwned = new Set([
  'server/model.ts', 'server/platform-llm.ts', 'package.json', 'package-lock.json',
  'pnpm-lock.yaml', 'pnpm-lock.yml', 'yarn.lock', 'next.config.ts', 'tsconfig.json',
  'AGENTS.md', '.gitignore', 'public/robots.txt', 'scripts/ensure-public.mjs', 'scripts/start-next.mjs', 'scripts/package-standalone.mjs',
  'scripts/start.sh', 'scripts/build.sh',
]);
const isPlatformOwned = source => platformOwned.has(source) || /^scripts\/(?:ensure-(?:deps|public)(?:\.[^/]+)?|lib\/heap(?:\.[^/]+)?)$/.test(source);
const blockedName = name => name.startsWith('.env') || /\.(?:db|sqlite|sqlite3|log|tsbuildinfo|pem|key|p12|pfx)$/i.test(name) || /^(?:auth|credentials|secrets)\.json$/i.test(name);
const selected = new Map();

async function collect(relative, directOnly = false) {
  const absolute = path.join(root, relative);
  const info = await lstat(absolute).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (!info) return;
  if (info.isSymbolicLink()) throw Error('SOURCE_SYMLINK: ' + relative);
  if (info.isDirectory()) {
    for (const item of (await readdir(absolute, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (forbiddenDirectories.has(item.name) || blockedName(item.name)) continue;
      if (directOnly && item.isDirectory()) continue;
      await collect(path.join(relative, item.name), directOnly);
    }
    return;
  }
  if (!info.isFile() || blockedName(path.basename(relative))) return;
  const sourcePath = slash(relative);
  if (sourcePath === 'scripts/package-platform-upgrade.mjs') return;
  if (sourcePath.startsWith('data/') && privateData.has(path.basename(relative))) return;
  const role = isPlatformOwned(sourcePath) ? 'reference-merge' : 'overlay';
  const buffer = await readFile(absolute);
  selected.set(sourcePath, { sourcePath, role, buffer, sha256: digest(buffer), path: role + '/' + sourcePath });
}

const contentRules = [
  { id: 'private-key-block', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]{32,}?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { id: 'known-api-token', pattern: /\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{35,}|AKIA[A-Z0-9]{16})\b/g },
  { id: 'bearer-literal', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{24,}/gi },
  { id: 'signed-or-token-url', pattern: /https?:\/\/[^\s"'<>]+[?&](?:access_token|api_key|x-amz-signature|signature|authorization|token)=([^\s"'&<>]{16,})/gi },
  { id: 'jwt-literal', pattern: /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\b/g },
  { id: 'credential-literal', pattern: /\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|secret)\s*[:=]\s*(['"])([^'"\s]{12,})\1/gi },
];
const fixtureValues = new Set(['server-only-test-key', 'server-only-key', 'private-test-key', 'test-api-key', 'private-coze-key', 'server-only-secret', 'not-a-real-api-key', 'fake-api-key-for-tests']);
// Existing mock-only, alphabetic fixture labels are exempted by exact path and value hash.
// All known token, signed URL, JWT and private-key rules still apply to these files.
const fixtureFingerprints = new Map([
  ['overlay/tests/backend.case-knowledge.test.ts', ['115f4ca60f773953fadc05501dd6de33076cdd098976d984ef3c73aeb4540050']],
  ['overlay/tests/backend.coze.test.ts', ['faec651c2d6919f41f58c6e04d580720689dbd1d9ecfaa8f3dd9652b6b371a9c', '68384027f546341081ba62e6db9035a667c5e8d8428ac1dc6975682afe9e986f']],
  ['overlay/tests/backend.deepseek-recommend.test.ts', ['c9fce1c2e0e3ca01ecd2bbf6e40af489d096afc934fa49d88ef3000293471e15']],
  ['overlay/tests/backend.model-config.test.ts', ['9bd655f483b112b53c15cffa9774762d646095534e1cb92165882adc52e3db8b', '06d11b54b8296152273332af5cf5591dc37badbfb705351b7de012b2d362bc3c', '867776a6c30d3ba19616f9e2e26cb07c895de0ef2ea80b243ed703866c145970']],
  ['overlay/tests/backend.model.test.ts', ['6c7a132578936f6fb894c331b763fdaf2226c01802fba122d0a26880c88de1c5']],
  ['overlay/tests/backend.stream.test.ts', ['faec651c2d6919f41f58c6e04d580720689dbd1d9ecfaa8f3dd9652b6b371a9c']],
]);

function scan(files) {
  const findings = [];
  for (const file of files) {
    const text = file.buffer.toString('utf8');
    for (const rule of contentRules) {
      rule.pattern.lastIndex = 0;
      for (const match of text.matchAll(rule.pattern)) {
        if (rule.id === 'credential-literal' && (fixtureValues.has(match[2]) || fixtureFingerprints.get(file.path)?.includes(digest(Buffer.from(match[2]))))) continue;
        findings.push({ path: file.path, rule: rule.id });
        break;
      }
    }
  }
  return findings;
}

const guide = [
  '# 见意平台源码更新与合并说明',
  '',
  '本包以打包时的本地业务代码为基线，用于更新既有平台项目。当前任务提供的最新平台修复为 c498753：public/robots.txt、scripts/ensure-public.mjs 及其依赖/构建接线、standalone 的 public 复制须保留；前序 9deab6f 的 SDK 构建修复同样保留。本机没有检出或实测该平台环境。本包不是浏览器验收报告，也不包含付费模型调用结果。',
  '',
  '## 目录与保留范围',
  '',
  '- overlay/：可合并的业务代码、测试、公开案例资料、设计范例、顶层演示源码及必要验证脚本。应用到既有项目时只覆盖对应文件，不先删除平台目录。',
  '- reference-merge/：本地模型路由、依赖与配置、启动器和打包器只供差异参考。禁止直接覆盖平台同名文件。',
  '- 保留平台 server/model.ts、server/platform-llm.ts、package.json、pnpm-lock、平台 AGENTS、next/ts 配置及 scripts/start-next、scripts/package-standalone、scripts/start.sh、scripts/build.sh、ensure-deps、heap 辅助脚本的 SDK 与部署改动。',
  '- 保留平台现有 media/ 视频和 demos/ 下原有独立工程。本包不重传约350条案例视频；若基线缺失这些资产，应从原项目恢复，并重新检查目录引用。本地当前没有 public/ 时，manifest 会明确记录，不生成占位素材。',
  '- 保留平台 c498753 的 public/robots.txt 与 public/ 目录，及 scripts/ensure-public.mjs 在 package/build.sh 中的接线；Docker runtime COPY 与 standalone 产物都需要 public。此前的隐藏 .gitkeep 已被非隐藏 robots.txt 替换，不要求恢复旧占位文件。本地 overlay 缺少 public/ 不表示应同步删除平台目录。',
  '- Next 入口目录必须统一：本地增强版采用根 app/，平台此前采用 src/app/。先比对两套入口并迁移平台必要改动，再选定一套目录；不要让过时 src/app/ 与根 app/ 同时混入类型检查或残留错误相对导入。保留业务 src/ 组件不等于保留旧 src/app/ 入口。',
  '- 不含环境文件、凭据、选材历史、同步状态、运行目录 catalog.json、数据库、依赖安装目录、Git 元数据或历史 artifacts。测试中的明确无效占位值不作为真实凭据。',
  '',
  '## 必须完成的 provider 合并',
  '',
  '1. 先保留并确认平台 9deab6f 的 SDK 构建修复与 c498753 的 public/ensure-public/robots 修复，再合并 overlay。保留 coder-coding-dev-sdk 的平台 file: 依赖、平台模型名与 Config 凭据管理，不降回自有密钥，不把 PlatformLlmConfig 强制断言为 DeepSeekConfig。',
  '2. 平台 server/model.ts 的 ModelConfig 继续包含 platform provider。使用一个统一的类型守卫/能力 helper 判断 deepseek 与 platform 是否进入完整设计链，避免各文件遗漏 provider 分支；不需要新建模型注册框架。server/design-prompt.ts 的规划、skill、motionDesign、参考账本、文字审查、格式纠正、deadline、onPlan 与 persistHistory 都要覆盖 platform。',
  '3. server/design-planning.ts 的 stageAnswer、planDesign、reviewDesignPrompt 接收支持完整链的配置联合。普通阶段按 provider 调用平台 platformAnswer 或现有 deepseekAnswer；完整保留 shared/design-planning.ts 与 shared/motion-design.ts 的 taskArchitecture、九项 style 与 motionDesign 契约，不退回旧 PagePlan 或只有 palette/typography 的结构。规划与文字审查各至多一次格式纠正，内容审查仍最多修订一次再复审，网络失败不自动重试；保留原文证据、素材真实性与虚假验收声明拒绝规则。内部规划不直接透传成公开 DemoResult 字段。',
  '4. 检查实际安装 SDK 的工具定义、工具增量、assistant/tool 消息、终止原因和取消接口。若 SDK 支持原生工具，增加同签名的 platformToolAnswer；若无原生工具，采用明确 JSON 动作协议，经同一平台 SDK 发出检索决策并执行本地允许名单。两种方式都保持8轮/24次调用预算、已读来源账本、未知工具拒绝与取消传播；最后一轮须收束为正式正文，不能继续请求工具后才因无下一轮报错。SDK原生路径按实际接口使用 tool_choice:none 或等价禁工具选项，仍拒绝未读来源。不得以不支持为由回退成单次 SDK 纯文本请求，也不能把固定候选或全库摘要冒充按需检索。',
  '5. server/demo.ts 的首次 generate_demo 对 platform 同样调用 generateDesignPrompt，传 persistHistory:false 并通过 onPlan 接收内部规划；完整链必须是规划→按需检索→writer→文字审查→HTML。落实已审查的 approvedDesignPrompt，HTML 通过现有结构安全校验后才写 visualDirection/motionDesign 意图摘要。局部 revise_demo 保留已有 HTML 与确认范围。',
  '6. server/demo.ts 与 design-prompt.ts 的兼容分支类型应排除 platform，普通 JSON 纠正和 HTML 生成也要分派到平台 SDK。检查评估脚本中的 deepseek-only 限制，按相同语义接入 platform；不能偷偷调用本地外部模型凭据。',
  '7. 动效与保留范围逻辑以本包最新源码和回归为准：纯静态需求不能继续受动态配额或动态降重限制；普通文案中的局部保留要求不能误触发全局差异豁免。平台 provider 必须走相同判断与校验，不能绕过或重写为宽松版本。',
  '',
  '## 保留平台打包、依赖与启动修复',
  '',
  '- 不使用本地 package.json 或 npm lock 覆盖平台依赖。对照 reference-merge 只添加实际需要的脚本或依赖；本次方法资源不要求安装 GSAP、Motion 或 p5。运行时 HTML 仍为离线内联原生实现。',
  '- 保留平台 scripts/package-standalone 的 SDK 真实路径解析、嵌套依赖复制及 public 复制逻辑，仅补入 skills/ 资源复制。保留平台 next.config 的 /api/** 路由追踪形式，并加入 skills/frontend-design/**/*.md 和 skills/motion-design/**/*。',
  '- 保留平台 scripts/start.sh、build.sh、ensure-deps、heap 和 start-next 的端口、生产模式、内存及 SDK 构建处理。不要运行本地参考启动器替换它们。',
  '- 平台前序发布曾因 public 目录交付失败；当前任务报告 c498753 已用非隐藏 robots.txt、ensure-public 与产物复制修复，并实测 GET robots.txt 返回200。本机未独立核验这些平台状态，集成时仍应读取真实构建、SDK打包、Next入口和启动日志；完成后经平台原流程重启并检查页面与 SSE，不能把本机打包当作上线回执。',
  '',
  '## 平台实测与结果边界',
  '',
  '- 本机没有 coder-coding-dev-sdk 本体，未验证其 tool-calling、取消或实际返回结构。由平台读取当前 SDK 类型/文档并验证，不根据兼容外形推断。',
  '- platformAnswer 应传递真实取消信号并处理等待中的流取消；仅在下个 chunk 到达时检查 signal 不足以证明上游立即停止。只收到非空内容不能当作完整成功，需按真实 SDK 终止协议拒绝截断与异常结束。',
  '- 先在平台运行类型检查、现有回归与原平台构建，确认 SDK 随 standalone 产物可用。再用平台真实凭据验证同一次请求经历规划、工具检索、writer、文字审查和 HTML，并验证来源账本、失败不记历史及停止操作。',
  '- 固定16项浏览器实测的重复率是参与重复关系的页面数除以全部16项，目标不超过30%。任一生成、加载、交互或证据检查失败、未知，都不能宣称通过；意图历史、方法名和本机协议测试不替代真实浏览器证据。',
  '- 不输出或保存密钥、令牌、Cookie、Authorization、模型私有思考或完整环境；只交付正式结果、来源与工具的安全摘要及实际运行证据。',
  '',
  '## 清单与重新打包',
  '',
  'manifest.json 记录文件路径、来源相对路径、角色、大小与 SHA256；元数据文件不计算自身哈希。secret-scan.json 只记录规则、路径和计数，不包含命中值。本包的 secret scan 是定向规则扫描，不宣称覆盖所有未知秘密格式。',
  '本地业务代码或模型格式容错更改后，从项目根目录运行 node scripts/package-platform-upgrade.mjs 重新生成本包；脚本不调用模型，不安装依赖。若发现凭据命中或打包期间源文件变化，会停止，不能把旧包当作新结果使用。',
  '',
].join('\n');

async function main() {
  await stat(path.join(root, 'server/design-prompt.ts'));
  await mkdir(output, { recursive: true });
  await rm(archive, { force: true });
  for (const directory of ['server', 'shared', 'src', 'app', 'skills', 'data', 'public', 'tests', 'design-library']) await collect(directory);
  await collect('demos', true);
  await collect('scripts');
  await collect('docs/coze-knowledge');
  for (const file of ['README.md', 'vitest.config.ts', 'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'next.config.ts', 'tsconfig.json', 'AGENTS.md', '.gitignore', 'docs/提示词质量参考.md', 'docs/Coze-提示词模式说明.md', 'docs/design-library.md', 'docs/reference-implementation-knowledge.md', 'docs/sources.md']) await collect(file);
  const files = [...selected.values()].sort((a, b) => a.path.localeCompare(b.path));
  const guideFile = { path: '合并说明.md', sourcePath: null, role: 'generated-guide', buffer: Buffer.from(guide, 'utf8') };
  guideFile.sha256 = digest(guideFile.buffer);
  const input = [...files, guideFile];
  const report = {
    scannedAt: new Date().toISOString(), scope: 'actual selected payload bytes; no credential values are emitted',
    rules: contentRules.map(rule => rule.id), explicitFixturePlaceholdersAllowed: fixtureValues.size,
    phase: 'source-selection', scannedFileCount: input.length, findings: scan(input),
  };
  await writeFile(path.join(output, 'secret-scan.json'), JSON.stringify(report, null, 2) + '\n');
  if (report.findings.length) {
    for (const finding of report.findings) console.error(JSON.stringify(finding));
    throw Error('SECRET_SCAN_BLOCKED');
  }
  for (const file of files) {
    if (digest(await readFile(path.join(root, file.sourcePath))) !== file.sha256) throw Error('SOURCE_CHANGED_RETRY: ' + file.sourcePath);
    if (file.role === 'overlay' && isPlatformOwned(file.sourcePath)) throw Error('PLATFORM_FILE_IN_OVERLAY: ' + file.sourcePath);
  }
  inside(output, bundle);
  await rm(bundle, { recursive: true, force: true });
  await mkdir(bundle, { recursive: true });
  for (const file of input) {
    const target = path.join(bundle, file.path);
    inside(bundle, target);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.buffer);
  }
  const git = args => { try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
  const manifest = {
    schemaVersion: 1, generatedAt: new Date().toISOString(), sourceCommit: git(['rev-parse', 'HEAD']), sourceBranch: git(['branch', '--show-current']),
    sourceState: 'working tree contents, including current uncommitted business changes',
    sourceDigest: digest(Buffer.from(files.map(file => file.sourcePath + ':' + file.sha256).join('\n'))),
    platformBaseline: { commit: 'c498753', previousSdkFix: '9deab6f', preservePublicAssets: ['public/robots.txt'], preservePublicSetup: 'scripts/ensure-public.mjs', verification: 'provided by task context; platform SDK and environment not verified locally' },
    fileCount: input.length, totalPayloadFileCount: input.length + 2,
    hashScope: 'all source and guide files; manifest.json and secret-scan.json are metadata and do not hash themselves',
    metadataFiles: ['manifest.json', 'secret-scan.json'],
    preservedPlatformPaths: [...platformOwned, 'scripts/ensure-deps*', 'scripts/ensure-public*', 'scripts/lib/heap*'],
    excluded: ['.env*', '.git/', 'node_modules/', '.next/', 'artifacts/', 'runtime catalog/history/sync data', 'databases and credentials', 'bulk media/ videos', 'nested demos/ projects'],
    publicDirectory: await stat(path.join(root, 'public')).then(() => 'business assets included').catch(() => 'absent in current source; no placeholder assets created'),
    localPlatformSdkVerified: false,
    files: input.map(file => ({ path: file.path, sourcePath: file.sourcePath, role: file.role, bytes: file.buffer.length, sha256: file.sha256 })),
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  const reportBytes = Buffer.from(JSON.stringify(report, null, 2) + '\n');
  await writeFile(path.join(bundle, 'manifest.json'), manifestBytes);
  await writeFile(path.join(bundle, 'secret-scan.json'), reportBytes);
  const actualFiles = [...input.map(file => ({ path: file.path, buffer: file.buffer })), { path: 'manifest.json', buffer: manifestBytes }, { path: 'secret-scan.json', buffer: reportBytes }];
  const actualFindings = [];
  for (const file of actualFiles) {
    const actual = await readFile(path.join(bundle, file.path));
    if (!actual.equals(file.buffer)) throw Error('BUNDLE_HASH_MISMATCH: ' + file.path);
    actualFindings.push(...scan([{ path: file.path, buffer: actual }]));
  }
  if (actualFindings.length) {
    for (const finding of actualFindings) console.error(JSON.stringify(finding));
    throw Error('ACTUAL_BUNDLE_SECRET_SCAN_BLOCKED');
  }
  report.phase = 'written-bundle-verified';
  report.scannedFileCount = actualFiles.length;
  report.pathScopedFixtureExemptions = [...fixtureFingerprints.keys()];
  const finalReportBytes = Buffer.from(JSON.stringify(report, null, 2) + '\n');
  if (scan([{ path: 'secret-scan.json', buffer: finalReportBytes }]).length) throw Error('SCAN_METADATA_INVALID');
  await writeFile(path.join(bundle, 'secret-scan.json'), finalReportBytes);
  await writeFile(path.join(output, 'secret-scan.json'), finalReportBytes);
  for (const file of files) if (digest(await readFile(path.join(root, file.sourcePath))) !== file.sha256) throw Error('SOURCE_CHANGED_RETRY: ' + file.sourcePath);
  if (process.platform !== 'win32') throw Error('ZIP_CREATION_REQUIRES_WINDOWS_POWERSHELL');
  // Explicit POSIX entry names keep Windows PowerShell archives portable to the Linux platform.
  const zipScript = "Add-Type -AssemblyName System.IO.Compression; Add-Type -AssemblyName System.IO.Compression.FileSystem; $zipRoot = [IO.Path]::GetFullPath($env:PLATFORM_UPGRADE_INPUT); $zipStream = [IO.File]::Create($env:PLATFORM_UPGRADE_OUTPUT); $zipArchive = [IO.Compression.ZipArchive]::new($zipStream, [IO.Compression.ZipArchiveMode]::Create, $false); try { foreach ($sourceFile in [IO.Directory]::EnumerateFiles($zipRoot, '*', [IO.SearchOption]::AllDirectories)) { $entryName = $sourceFile.Substring($zipRoot.Length + 1).Replace([char]92, [char]47); [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zipArchive, $sourceFile, $entryName, [IO.Compression.CompressionLevel]::Optimal) | Out-Null } } finally { $zipArchive.Dispose(); $zipStream.Dispose() }";
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', zipScript], {
      cwd: root, env: { ...process.env, PLATFORM_UPGRADE_INPUT: bundle, PLATFORM_UPGRADE_OUTPUT: archive }, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch { await rm(archive, { force: true }); throw Error('ZIP_CREATION_FAILED'); }
  await writeFile(path.join(output, 'manifest.json'), manifestBytes);
  await writeFile(path.join(output, '合并说明.md'), guideFile.buffer);
  const archiveBytes = await readFile(archive);
  const delivery = { archive: slash(path.relative(root, archive)), bytes: archiveBytes.length, sha256: digest(archiveBytes), sourceDigest: manifest.sourceDigest, sourceFileCount: files.length, payloadFileCount: manifest.totalPayloadFileCount, secretFindings: 0, localPlatformSdkVerified: false };
  await writeFile(path.join(output, 'delivery.json'), JSON.stringify(delivery, null, 2) + '\n');
  console.log(JSON.stringify(delivery));
}

try { await main(); }
catch (error) { console.error(error instanceof Error ? error.message : 'PLATFORM_UPGRADE_PACKAGE_FAILED'); process.exitCode = 1; }
