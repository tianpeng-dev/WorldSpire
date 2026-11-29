# 教材逐页离线提取

在仓库根目录运行。需要 Python 3.10 或更高版本，以及安装了 `chi_sim` 和 `eng` 语言数据的 Tesseract 5。

```sh
python3 materials/textbooks/tools/extract-pages.py --validate-only
python3 materials/textbooks/tools/extract-pages.py --jobs 4
```

默认读取 `materials/textbooks/pep-*/manifest.json` 及其对应的 `pages/` 原始 JPEG。可重复传入 `--book-id` 以指定教材。`--validate-only` 仅检查清单、页序、文件大小和 SHA-256。实际提取还会核对 Tesseract 读取到的图像尺寸。提取过程使用本地图像和语言数据。

输入清单包含 `book_id`、`total_pages`、`pdf.pages` 及按页序排列的 `pages`。每页记录含 `viewer_page`、`pdf_page`、`file`、`source_url`、`sha256`、`bytes`、`width_px`、`height_px`。从阅读器第 1 页开始，图片采用 `pages/001.jpg`、`pages/002.jpg` 的命名规则。提取程序只读取页图与清单，`pdf` 字段用于核对清单中登记的页数。

## JSONL 数据契约

每册输出 `.scratch/commercial-upgrade/extracted/pep-<book_id>.jsonl`，采用 UTF-8 编码，每行一页，按 `viewer_page` 升序排列。单册文件在该册全部页通过检查后原子替换。结果文件由本机运行账户读取，需按现有授权用途保存在本机。

- `schema_version` 为 `1`。`page_key` 为 `pep:<book_id>:<viewer_page>`，页序使用十进制整数且无前导零。`book_id` 为字符串。`viewer_page` 和 `pdf_page` 均保留清单的原始页序，包含封面及前后页。`printed_page_label` 为 `null`，待审校补录。
- `source` 包含 `file`、`source_url`、`sha256`、`bytes`、`width_px`、`height_px`。`file` 相对于该册清单所在目录。相同图像出现在不同页序时分别保留记录。
- `ocr` 包含 `engine`、`engine_version`、`languages`、`page_segmentation_mode`、`diagnostics`、`raw_tsv`、`raw_text`、`lines`、`word_count`、`low_confidence_word_count` 和 `mean_word_confidence`。语言顺序为 `chi_sim`、`eng`，布局分割模式为 `3`。`diagnostics` 保留引擎的标准错误输出。`raw_tsv` 保留引擎原始输出。`raw_text` 仅以空格连接同一行的识别词，以换行连接各行。
- `ocr.lines` 按 Tesseract 输出的阅读顺序保留每行的 `block_num`、`paragraph_num`、`line_num`、`bbox` 和 `words`。每个词含 `word_num`、`bbox`、`confidence`、`text`。`bbox` 为 `[left, top, width, height]`，单位为源图像像素，原点是左上角。行、词编号均来自引擎输出。没有识别词的页仍保留页记录。词数仅统计含非空白字符的识别词，低置信度指小于 `70`，没有识别词时平均词置信度为 `null`。

OCR 结果供人工审校。多栏顺序、插图内文字、练习框和低置信度识别词需逐页对照原件复核。后续环节应区分源图、识别文本及审校后的结构化内容。发布范围由对应的商业使用和在线传播授权决定。
