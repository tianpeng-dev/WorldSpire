# 私有教材暂存导入

使用 Node.js 24，在 `wordspire-app` 目录下执行。导入使用 `textbook_private` schema，教材、版次、原图索引、识别批次、识别结果和 OCR 文本块由不同表保存。原始图片和 PDF 保存在获准的原件目录中，数据库只存索引、哈希与识别数据。

## 输入

- `--edition` 指定 UTF-8 JSON 册次清单。字段为 `book_id`、`title`、`series`、`publisher`、`grade`、`volume`、`edition_key`、`edition_label`、`isbn`、`source_url`、`source_sha256` 和 `page_count`。`grade` 使用 0–12 的整数，其中 0 表示启蒙阶段。`isbn` 未核实时填 `null`。`edition_key` 是书号下的稳定标识，`source_sha256` 是该册完整 PDF 的小写 SHA-256。本地原件可使用指向该 PDF 的 `file:` 地址和带 `#page=N` 的逐页来源。
- `--input` 指定逐页 JSONL，直接使用 [教材提取工具](../../../materials/textbooks/tools/README.md) 的 `schema_version: 1` 输出。文件按阅读器页序递增，印刷页码可以待核实。完整批次须覆盖清单登记的每个阅读器和 PDF 页序。每页保留原始 TSV、词与行坐标、识别器参数和诊断。OCR 文本块以有文字的识别行为单位，保留原文、原文 SHA-256、原图像素区域和平均词置信度。规范化只合并空白并应用 Unicode NFC。
- `--source-pdf` 指定册次清单对应的整册 PDF。`--source-root` 指定含 `pages/` 原图的教材目录。导入前会重新计算原件及每个输入页面的 SHA-256，核对图像大小、页序、识别坐标和词数。

## 本地验证和导入

```sh
node --import tsx scripts/textbooks/import.ts \
  --edition "$EDITION_JSON" --input "$PAGE_JSONL" \
  --source-pdf "$ORIGINAL_PDF" --source-root "$BOOK_DIRECTORY" \
  --mode sample --dry-run
```

`--dry-run` 校验输入并输出逐页计数。`--mode` 默认是 `complete`。实际入库前，对隔离的 PostgreSQL 运行项目迁移。通过 `WORDSPIRE_TEXTBOOK_POSTGRES_URL` 明确提供该数据库地址，移除 `--dry-run` 后执行同一命令。本地连接使用 `127.0.0.1` 或 `[::1]`。连接地址需要明确数据库名称，不带查询参数。

每个批次在单一事务中写入并回读。回读重新计算输入指纹，核对原件页、OCR 载荷、文本块及计数。相同内容再次执行返回 `already_imported`，并重新完成回读。识别内容或参数产生变化时建立新批次，保留既有批次。页序、原图标识或版本资料发生冲突时终止事务。失败以非零状态和错误诊断返回，可在获准环境内保存运行日志。批次统计会列出识别不到文字的页及低置信度词数，供后续人工核对。

## 章节审计与练习课程

完成整册 OCR 批次后，使用 `node --import tsx scripts/textbooks/import-sections.ts --input "$SECTION_JSON"` 导入章节审计。文件存放在项目的 `.scratch/`，记录原件与 OCR 批次哈希、单元和课时层级、每个物理页的归属、证据和复核状态。安装器核对每页原图哈希、页序和引用的 OCR 文本块，回读章节、页面和关联记录。需要先核对文件与数据库对应关系时可加上 `--dry-run`。

使用 `node --import tsx scripts/textbooks/import-transcripts.ts --input "$TRANSCRIPT_JSON"` 将校订稿关联到已导入的章节审计批次。输入放在 `.scratch/`，包含 `schema_version: 1`、`book_id`、`edition_key`、`source_sha256`、`section_batch_sha256` 和 `pages`。每页包括 `viewer_page`、`image_sha256`、`text`、`status` 和 `issues`。对照原页确认的页面使用 `confirmed` 和空的问题列表，存在未核实内容的页面使用 `needs_review` 并记录待复核位置。导入器验证整册页序与原图哈希，重复导入同一批次时重新校验回读结果。

使用 `node --import tsx scripts/textbooks/install-curriculum.ts --dry-run` 检查练习配置。实际安装时提供 `WORDSPIRE_CURRICULUM_POSTGRES_URL` 并移除 `--dry-run`，可在本地验收库中打开启蒙教材和三年级上下册的课程。练习使用独立的课时目标及原创题目，课程安装与私有 OCR、章节审计导入分别执行。

Vercel 生产构建通过并完成数据库迁移后，使用生产数据库连接在一个事务内发布三册练习课程。部署日志记录各册的单元、课时、关卡及题目数量。生产课程发布读取版本管理中的练习配置和词汇题素材，只写应用课程、单元、关卡与题目表。教材原件、OCR 和校订稿使用本地私有导入流程。

## 受限远程存储

远程导入显式指定 `--target remote --storage-evidence PATH`。审批记录须来自负责教材授权的人员，并包含下列字段。

- `scope` 固定为 `restricted_remote_storage`，`reference` 记录可核查的审批编号或存档引用，`approved_by` 记录授权责任人。
- `approved_at` 和 `expires_at` 使用带时区的 ISO 8601 日期时间。
- `destination` 为 `host:port/database`，端口必须显式写出。
- `book_id`、`edition_key` 和 `source_sha256` 与获准存储的原件一致。

导入器会在建立远程连接前验证审批记录的有效期和匹配范围，并使用校验证书的 TLS。审批记录的真实性由操作人员核查。远程应用账号应与迁移及教材导入账号分开，使用普通数据库角色。暂存表启用行级安全且不配置公开策略，`PUBLIC` 无 schema 和表权限。表所有者、超级用户及具备越过行级安全权限的账号须限制在授权运维范围。商用发布和公开传播须有对应的独立授权与内容复核。
