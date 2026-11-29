import { readFile } from "node:fs/promises";
import { z } from "zod";
import { compileBook } from "@/lib/content/textbook-curriculum";

const curricula = [
  { key: "ff-starter" },
  { key: "pep3a", checked: "pep-1212001301244/vocabulary-pdf-093-096/vocabulary.json", size: 136 },
  { key: "pep3b", checked: "pep-1212001302244/vocabulary-pdf-093-095/vocabulary.json", size: 112 },
] as const;
const vocabularySchema = z.object({ vocabulary: z.array(z.object({
  unit_number: z.int().min(1).max(6), english: z.string().trim().min(1).max(64), meaning_zh: z.string().trim().min(1).max(128),
})) });

async function readJson(url: URL): Promise<unknown> {
  return JSON.parse(await readFile(url, "utf8"));
}

export async function loadTextbookCurricula() {
  return Promise.all(curricula.map(async source => {
    const book = await readJson(new URL("../../src/lib/content/textbook-curriculum/" + source.key + ".json", import.meta.url));
    const groups = new Map<number, { word: string; meaning: string; visual: string }[]>();
    if ("checked" in source) {
      const { vocabulary } = vocabularySchema.parse(await readJson(new URL("../../../materials/textbooks/" + source.checked, import.meta.url)));
      if (vocabulary.length !== source.size) throw new Error("附录词汇数量与当前原件清单不符 " + source.key);
      for (const entry of vocabulary) {
        const group = groups.get(entry.unit_number) ?? [];
        group.push({ word: entry.english, meaning: entry.meaning_zh, visual: "" });
        groups.set(entry.unit_number, group);
      }
    }
    const pack = compileBook(book, groups);
    if (pack.id !== source.key) throw new Error("课程标识与资料路径不一致 " + source.key);
    return pack;
  }));
}
