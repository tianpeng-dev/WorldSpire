import { createHash } from "node:crypto";
import { z } from "zod";
import { selectionGroups, storedActivitySchema, type StoredActivity } from "@/lib/learning/activity";
import type { PublicActivity } from "@/lib/learning/activity-contract";
import type { LessonReference } from "@/types";

const label = z.string().trim().min(1).max(128);
const passage = z.string().trim().min(1).max(320);
const termSchema = z.strictObject({ word: z.string().min(1).max(64), meaning: label, visual: z.string().max(16) });
const dialogueSchema = z.strictObject({ line: passage, reply: passage, distractor: passage, followUp: passage, followReply: passage, followDistractor: passage });
const storySchema = z.strictObject({ frames: z.array(passage).length(3), question: label, answer: label, distractor: label, evidence: z.int().min(0).max(2) });
const unitSchema = z.strictObject({
  title: label,
  lessons: z.array(z.strictObject({ title: label, pages: z.array(z.int().positive()).min(1) })).min(1),
  terms: z.array(termSchema).min(6),
  sentences: z.array(z.strictObject({ text: passage, meaning: label })).min(4),
  listening: z.array(passage).min(2),
  dialogue: z.array(dialogueSchema).min(2),
  story: z.array(storySchema).min(2),
});
export const bookSchema = z.strictObject({
  bookKey: z.enum(["ff-starter", "pep3a", "pep3b"]),
  title: label,
  units: z.array(unitSchema).min(6).max(12),
});

type Book = z.infer<typeof bookSchema>;
type Unit = z.infer<typeof unitSchema>;
type Term = z.infer<typeof termSchema>;
type StoredQuestion = {
  type: "meaning_match" | PublicActivity["kind"];
  targetWord: string;
  options: string[];
  correctIndex: number;
  activity?: StoredActivity;
};
export type CompiledQuestion = StoredQuestion & { id: string };
export interface CompiledStage {
  id: string;
  title: string;
  order: number;
  questions: CompiledQuestion[];
  review: CompiledQuestion[];
}
interface CompiledUnit { id: string; title: string; lessons: LessonReference[]; stages: CompiledStage[] }
export interface CompiledBook { id: Book["bookKey"]; title: string; units: CompiledUnit[]; starter: boolean }
type StageExercises = { title: string; questions: StoredQuestion[]; review: StoredQuestion[] };

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const numberId = (index: number) => String(index + 1).padStart(2, "0");
const choiceId = (seed: string, index: number) => digest(seed + "/choice/" + index).slice(0, 12);
function shuffle<T>(items: T[], seed: string): T[] {
  return items.map((item, index) => ({ item, key: digest(seed + "/" + index) }))
    .sort((first, second) => first.key.localeCompare(second.key)).map(row => row.item);
}
function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  return [...new Map(items.map(item => [key(item), item])).values()];
}
const clean = (text: string) => text.toLowerCase().normalize("NFKC").replace(/[‘’]/gu, "'").trim();
const spokenAttributes = new Set(["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
  "red", "green", "blue", "white", "black", "yellow", "pink", "brown", "orange"]);
const starterNumbers = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const starterSounds = [
  [[["A", "apple"]], [["B", "boy"]]],
  [[["C", "cat"]], [["D", "dog"]]],
  [[["E", "egg"]], [["F", "fish"]]],
  [[["G", "girl"]], [["H", "horse"], ["I", "insect"]]],
  [[["J", "juice"]], [["K", "key"], ["L", "lion"]]],
  [[["M", "mango"]], [["N", "nose"], ["O", "octopus"]]],
  [[["P", "panda"]], [["Q", "queen"], ["R", "rainbow"]]],
  [[["S", "sock"]], [["T", "turtle"], ["U", "umbrella"]]],
  [[["V", "violin"]], [["W", "wall"], ["X", "fox"]]],
  [[["Y", "yogurt"]], [["Z", "zebra"]]],
] as const;

function vocabulary(term: Term, terms: Term[], seed: string): StoredQuestion {
  const meaningParts = (text: string) => text.split(/[，,；;、]/u).map(part => part.trim());
  const correctParts = new Set(meaningParts(term.meaning));
  const other = uniqueBy(shuffle(terms, seed).filter(item => clean(item.word) !== clean(term.word)
    && meaningParts(item.meaning).every(part => !correctParts.has(part))), item => item.meaning).slice(0, 3);
  if (other.length < 2) throw new Error("词义题缺少明确的干扰项 " + term.word);
  const options = shuffle([term.meaning, ...other.map(item => item.meaning)], seed + "/choices");
  return { type: "meaning_match", targetWord: term.word, options, correctIndex: options.indexOf(term.meaning) };
}

function structured(view: PublicActivity, answers: string[][], explanation: string): StoredQuestion {
  const activity = storedActivitySchema.parse({ view, answers, explanation });
  const options = selectionGroups(view, answers[0])[0].map(choice => choice.label);
  return { type: view.kind, targetWord: view.kind, options, correctIndex: 0, activity };
}

function recognizedTerm(text: string, terms: Term[]) {
  const tokens = clean(text).match(/[a-z]+(?:'[a-z]+)?/gu) ?? [];
  const plural = (word: string) => {
    if (/[bcdfghjklmnpqrstvwxyz]y$/u.test(word)) return word.slice(0, -1) + "ies";
    return word + (/(?:s|x|ch|sh|mango|tomato)$/u.test(word) ? "es" : "s");
  };
  const found = terms.map(term => {
    const words = clean(term.word).match(/[a-z]+(?:'[a-z]+)?/gu) ?? [];
    const offset = words.length > 0 ? tokens.findIndex((_, index) => words.every((word, step) =>
      tokens[index + step] === word || (step === words.length - 1 && tokens[index + step] === plural(word)))) : -1;
    return { term, offset, length: words.length };
  }).filter(match => match.offset >= 0);
  found.sort((a, b) => b.length - a.length || b.offset - a.offset);
  if (!found.length) throw new Error("听力指令找不到对应词语 " + text);
  return found[0].term;
}

function listen(audioText: string, targets: Term[], terms: Term[], seed: string, starter: boolean) {
  const wanted = uniqueBy(targets, item => clean(item.word));
  const distractors = uniqueBy(shuffle(terms, seed).filter(item => !wanted.some(target => clean(target.word) === clean(item.word)
    || target.meaning === item.meaning)), item => item.meaning).slice(0, starter ? 2 : 3);
  if (distractors.length < 2) throw new Error("听力关缺少可区别选项 " + audioText);
  const options = [...wanted, ...distractors].map((term, index) => ({
    id: choiceId(seed, index), label: term.meaning, visual: term.visual || undefined,
  }));
  const names = wanted.map(term => term.meaning).join("、");
  return structured({ kind: "listen_dispatch", audioText, choices: shuffle(options, seed + "/listen"), count: wanted.length },
    [options.slice(0, wanted.length).map(option => option.id)], audioText + " 对应 " + names + "。");
}

function listeningPractice(unit: Unit, terms: Term[], seed: string, starter: boolean) {
  return unit.listening.map((sentence, index) => {
    const explicitLetters = /\b(?:letters?|cards?)\b/iu.test(sentence) ? sentence.match(/\b[A-Z]\b/gu) : null;
    const singleLetter = /\bletter\s+([a-z])\b/iu.exec(sentence)?.[1];
    const requestedLetters = explicitLetters ?? (singleLetter ? [singleLetter] : []);
    if (requestedLetters.length) {
      const letters = /\bsmall\b/iu.test(sentence) ? "abcdefghijklmnopqrstuvwxyz" : "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
      const targets = [...letters].map(word => ({ word, meaning: word, visual: "" }));
      return listen(sentence, requestedLetters.map(letter => targets.find(target => clean(target.word) === clean(letter))!),
        targets, seed + "/letter-" + index, starter);
    }
    const segments = sentence.split(/(?:[.!]\s+|[,;]\s*|\band\s+)(?:then\s+)|\band\s+(?:(?:the|your)\s+)?/iu);
    const targets = segments.flatMap(segment => {
      const primary = recognizedTerm(segment, terms);
      const words = clean(segment).match(/[a-z]+/gu) ?? [];
      const singular = clean(primary.word);
      const at = words.findIndex(word => word === singular || word.startsWith(singular));
      const attributes = at < 0 ? [] : words.slice(0, at).filter(word => spokenAttributes.has(word));
      const attributesInUnit = attributes.flatMap(word => terms.filter(term => clean(term.word) === word));
      return [...attributesInUnit, primary];
    });
    return listen(sentence, targets, terms, seed + "/l" + index, starter);
  });
}

function dialoguePractice(item: z.infer<typeof dialogueSchema>, seed: string) {
  if (clean(item.reply) === clean(item.distractor) || clean(item.followReply) === clean(item.followDistractor)) {
    throw new Error("对话回复和干扰项重复 " + item.line);
  }
  const alternatives = [
    [/\bI am\b/u, "I'm"], [/\byou are\b/u, "you're"], [/\bIt is\b/u, "It's"],
    [/\bI have\b/u, "I've got"], [/\bI would\b/u, "I'd"], [/\bSure\b/u, "Of course"],
  ] as const;
  const pattern = alternatives.find(([regex]) => regex.test(item.reply));
  const alternative = pattern ? item.reply.replace(pattern[0], pattern[1]) : null;
  const replies = [{ id: choiceId(seed, 0), label: item.reply }];
  if (alternative && clean(alternative) !== clean(item.distractor)) replies.push({ id: choiceId(seed, 1), label: alternative });
  const goodIds = replies.map(reply => reply.id);
  const distractorId = choiceId(seed, 2);
  const followReplyId = choiceId(seed, 3);
  const goodFollowUp = { line: item.followUp, choices: shuffle([
    { id: followReplyId, label: item.followReply }, { id: choiceId(seed, 4), label: item.followDistractor },
  ], seed + "/next") };
  const branches = Object.fromEntries(goodIds.map(id => [id, goodFollowUp]));
  branches[distractorId] = {
    line: "Could you say that in a different way?",
    choices: shuffle([{ id: choiceId(seed, 5), label: item.reply }, { id: choiceId(seed, 6), label: item.distractor }], seed + "/repair"),
  };
  return structured({
    kind: "dialogue_partner", line: item.line,
    choices: shuffle([...replies, { id: distractorId, label: item.distractor }], seed), branches,
  }, goodIds.map(id => [id, followReplyId]), "先回应对方的意思，再接住下一句话。可以说 " + item.reply + " " + item.followReply);
}

function sentencePractice(item: Unit["sentences"][number], seed: string, starter: boolean) {
  const words = item.text.trim().split(/\s+/u);
  if (words.length < 2 || words.length > 16) throw new Error("句子修理的词块数量超出范围 " + item.text);
  const tiles = words.map((label, index) => ({ id: choiceId(seed, index), label }));
  const ordered = [...tiles];
  const shuffled = shuffle(tiles, seed);
  if (shuffled.every((tile, index) => tile.id === tiles[index].id)) shuffled.push(shuffled.shift()!);
  return structured({ kind: "sentence_repair", scene: starter ? item.meaning : "把词块排成一句话，表达“" + item.meaning + "”。", tiles: shuffled },
    [ordered.map(tile => tile.id)], item.text + " 意思是“" + item.meaning + "”。");
}

function storyPractice(item: Unit["story"][number], seed: string) {
  if (clean(item.answer) === clean(item.distractor)) throw new Error("绘本线索选项重复 " + item.question);
  const frames = item.frames.map((label, index) => ({ id: "frame-" + numberId(index), label }));
  const predictionId = choiceId(seed, 0);
  const choices = shuffle([{ id: predictionId, label: item.answer }, { id: choiceId(seed, 1), label: item.distractor }], seed);
  return structured({ kind: "storybook_clues", frames, prompt: item.question, choices },
    [[predictionId, frames[item.evidence].id]], "第 " + (item.evidence + 1) + " 格提供了线索，答案是“" + item.answer + "”。");
}

function starterSoundStage(title: string, sounds: (typeof starterSounds)[number][number], seed: string): StageExercises {
  const letters = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", word => ({ word, meaning: word, visual: "" }));
  const practice = (review: boolean) => sounds.map(([letter, word], index) => {
    const position = letter === "X" ? "last" : "first";
    const alphabet = review ? letters.map(item => ({ ...item, meaning: item.meaning.toLowerCase() })) : letters;
    const target = alphabet.find(item => item.word === letter)!;
    const instruction = review ? "Listen: " + word + ". Tap its " + position + " letter."
      : letter === "X" ? "Listen to fox. Which letter do you write at the end of fox?"
      : "Listen to " + word + ". Which letter makes the first sound in " + word + "?";
    return listen(instruction, [target], alphabet, seed + "/" + index + "/" + review, true);
  });
  return { title, questions: practice(false), review: practice(true) };
}

function starterNumberStage(unitIndex: number, seed: string): StageExercises {
  const numbers = starterNumbers.map((word, index) => ({ word, meaning: String(index + 1), visual: "" }));
  const [first, second] = numbers.slice(unitIndex * 2, unitIndex * 2 + 2);
  return {
    title: "听数字排顺序",
    questions: [
      listen("Find number " + first.word + ".", [first], numbers, seed + "/first", true),
      listen("Find number " + second.word + ".", [second], numbers, seed + "/second", true),
      listen("Tap " + first.word + ", then " + second.word + ".", [first, second], numbers, seed + "/pair", true),
    ],
    review: [listen("Tap " + second.word + ", then " + first.word + ".", [second, first], numbers, seed + "/reverse", true)],
  };
}

function stageExercises(unit: Unit, verified: Term[], seed: string, starter: boolean, unitIndex: number): StageExercises[] {
  const terms = uniqueBy([...verified, ...unit.terms], item => clean(item.word) + "/" + item.meaning);
  const playableTerms = uniqueBy(unit.terms, item => clean(item.word));
  const listenVariants = listeningPractice(unit, playableTerms, seed, starter);
  const doubleListen = listen("First touch " + playableTerms[0].word + ". Then touch " + playableTerms[1].word + ".",
    playableTerms.slice(0, 2), playableTerms, seed + "/ordered-listen", starter);
  const dialogue = unit.dialogue.map((entry, index) => dialoguePractice(entry, seed + "/d" + index));
  const sentences = unit.sentences.map((entry, index) => sentencePractice(entry, seed + "/s" + index, starter));
  const story = unit.story.map((entry, index) => storyPractice(entry, seed + "/story" + index));
  if (starter) {
    const [firstSounds, secondSounds] = starterSounds[unitIndex];
    const identification = playableTerms.map((term, index) =>
      listen("Find " + term.word + ".", [term], playableTerms, seed + "/word" + index, true));
    return [
      { title: "听音找图", questions: [...identification, listenVariants[0]], review: [listenVariants[1], doubleListen, ...identification.slice(0, 2)] },
      { title: "情境对话与组句", questions: [dialogue[0], sentences[0], dialogue[1], sentences[1]], review: [dialogue[1], sentences[2], sentences[3]] },
      starterSoundStage("听音认字母（一）", firstSounds, seed + "/phonics-a"),
      starterNumberStage(unitIndex, seed + "/number"),
      starterSoundStage("听音认字母（二）", secondSounds, seed + "/phonics-b"),
      { title: "故事找线索", questions: [story[0], story[1]], review: [story[1], story[0]] },
    ];
  }
  const basic = (group: Term[], name: string) => group.map((term, index) => vocabulary(term, terms, seed + name + index));
  const main = terms.slice(0, Math.ceil(terms.length / 2));
  const extended = terms.slice(main.length);
  const comprehensive = [listenVariants[0], dialogue[0], sentences[0], story[0], basic(main.slice(0, 1), "c")[0]];
  const revisit = [doubleListen, dialogue[1], sentences[2], story[1], basic(extended.slice(0, 1), "r")[0]];
  return [
    { title: "词语辨认", questions: basic(main, "a"), review: basic(main, "ar") },
    { title: "词义与表达", questions: basic(extended, "b"), review: basic(extended, "br") },
    { title: "听力调度", questions: [...listenVariants, doubleListen], review: [doubleListen, ...listenVariants.slice(1)] },
    { title: "对话搭档", questions: dialogue, review: dialogue.slice(1) },
    { title: "句子修理", questions: sentences.slice(0, 2), review: sentences.slice(2) },
    { title: "绘本线索", questions: story, review: story.slice(1) },
    { title: "单元综合", questions: comprehensive, review: revisit },
    { title: "单元复现", questions: revisit, review: [listenVariants[1], dialogue[1], sentences[3], story[1]] },
  ];
}

export function compileBook(raw: unknown, verified: ReadonlyMap<number, Term[]>): CompiledBook {
  const book = bookSchema.parse(raw);
  const starter = book.bookKey === "ff-starter";
  const pageLimit = { "ff-starter": 83, pep3a: 104, pep3b: 102 }[book.bookKey];
  if (book.units.length !== (starter ? starterSounds.length : 6)) throw new Error("关卡未覆盖整册单元 " + book.bookKey);
  const unitPacks = book.units.map((unit, unitIndex): CompiledUnit => {
    const unitId = book.bookKey + "-u" + numberId(unitIndex);
    if (starter && unit.lessons.length !== 6) throw new Error("启蒙单元需要覆盖六个课时 " + unitId);
    for (const lesson of unit.lessons) {
      if (new Set(lesson.pages).size !== lesson.pages.length || lesson.pages.some(page => page > pageLimit)) {
        throw new Error("课时页码重复或超出原件 " + unitId + "/" + lesson.title);
      }
    }
    const stages = stageExercises(unit, verified.get(unitIndex + 1) ?? [], unitId, starter, unitIndex).map((stage, index) => {
      const id = unitId + "-s" + numberId(index);
      const rows = (questions: StoredQuestion[], mode: string) => questions.map((question, itemIndex) => ({
        ...question, id: "q" + digest(JSON.stringify([id, mode, itemIndex, question])).slice(0, 20),
      }));
      if (!stage.questions.length || !stage.review.length) throw new Error("练习与复习都需要至少一道题 " + id);
      return { id, title: stage.title, order: index + 1, questions: rows(stage.questions, "learn"), review: rows(stage.review, "review") };
    });
    return { id: unitId, title: unit.title, lessons: unit.lessons, stages };
  });
  if (new Set(unitPacks.map(unit => unit.title)).size !== unitPacks.length) throw new Error("单元标题重复 " + book.bookKey);
  return { id: book.bookKey, title: book.title, starter, units: unitPacks };
}
