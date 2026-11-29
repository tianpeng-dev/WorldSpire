"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { DragEvent, ReactNode } from "react";
import { ArrowRight, Check, GripVertical, Volume2 } from "lucide-react";
import type { ActivityAnswer, PublicActivity } from "@/lib/learning/activity-contract";
import styles from "./activity-question.module.css";

type ActivityKind = PublicActivity["kind"];
type ActivityOf<Kind extends ActivityKind> = Extract<PublicActivity, { kind: Kind }>;
type Choice = ActivityOf<"listen_dispatch">["choices"][number];

interface ActivityControls {
  disabled: boolean;
  onSubmit: (answer: ActivityAnswer) => void;
}

type ActivityProps<Kind extends ActivityKind> = ActivityControls & { activity: ActivityOf<Kind> };

function textLanguage(text: string) {
  return /\p{Script=Han}/u.test(text) ? "zh-CN" : "en";
}

function ActivityPanel({ title, hint, answer, disabled, onSubmit, children }: ActivityControls & {
  title: string;
  hint: string;
  answer: ActivityAnswer | null;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section className={styles.activity} aria-labelledby={titleId}>
      <header className={styles.header}>
        <h2 id={titleId}>{title}</h2>
        <p>{hint}</p>
      </header>
      <fieldset className={styles.controls} disabled={disabled} aria-labelledby={titleId}>
        {children}
        <button type="button" className={styles.submit} disabled={!answer} onClick={() => {
          if (answer && !disabled) onSubmit(answer);
        }}>
          提交答案 <ArrowRight size={19} aria-hidden="true" />
        </button>
      </fieldset>
    </section>
  );
}

function ChoiceButton({ choice, selected, onSelect, disabled, order, frame }: {
  choice: Choice;
  selected: boolean;
  onSelect: (id: string) => void;
  disabled?: boolean;
  order?: number;
  frame?: number;
}) {
  return (
    <button type="button" className={frame === undefined ? styles.choice : styles.frame}
      aria-pressed={selected} disabled={disabled} onClick={() => onSelect(choice.id)}>
      {frame !== undefined && <span className={styles.frameNumber}>第 {frame} 格</span>}
      <span className={styles.choiceContent}>
        {choice.visual && <span className={styles.visual} aria-hidden="true">{choice.visual}</span>}
        <span lang={textLanguage(choice.label)} className={styles.choiceLabel}>{choice.label}</span>
      </span>
      {order !== undefined && <span className={styles.choiceOrder}><span className="sr-only">选择顺序 </span>{order}</span>}
      {selected && order === undefined && <Check className={styles.check} size={19} aria-hidden="true" />}
    </button>
  );
}

function ChoiceGroup({ label, choices, selected, onSelect }: {
  label: string;
  choices: Choice[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <fieldset className={styles.group}>
      <legend>{label}</legend>
      <div className={styles.options}>
        {choices.map((choice) => (
          <ChoiceButton key={choice.id} choice={choice} selected={selected === choice.id} onSelect={onSelect} />
        ))}
      </div>
    </fieldset>
  );
}

type SpeechState =
  | { status: "idle" | "preparing" | "speaking" | "unsupported" }
  | { status: "failed"; error: unknown };

function supportsSpeech() {
  return typeof window.speechSynthesis?.speak === "function" && typeof window.SpeechSynthesisUtterance === "function";
}

function useSpeechPlayback(disabled: boolean) {
  const [playCount, setPlayCount] = useState(0);
  const [speech, setSpeech] = useState<SpeechState>({ status: "idle" });
  const active = useRef<{ utterance: SpeechSynthesisUtterance; timer: number } | null>(null);

  const cancelSpeech = useCallback(() => {
    if (!active.current) return false;
    window.clearTimeout(active.current.timer);
    active.current = null;
    window.speechSynthesis.cancel();
    return true;
  }, []);

  useEffect(() => {
    if (!supportsSpeech()) setSpeech({ status: "unsupported" });
    return () => { cancelSpeech(); };
  }, [cancelSpeech]);

  useEffect(() => {
    if (disabled && cancelSpeech()) setSpeech({ status: "idle" });
  }, [cancelSpeech, disabled]);

  function stopSpeech() {
    if (cancelSpeech()) setSpeech({ status: "idle" });
  }

  function play(text: string) {
    if (active.current || disabled) return;
    if (!supportsSpeech()) {
      setSpeech({ status: "unsupported" });
      return;
    }

    let utterance: SpeechSynthesisUtterance;
    try {
      utterance = new window.SpeechSynthesisUtterance(text);
    } catch (error) {
      setSpeech({ status: "failed", error });
      return;
    }
    utterance.lang = "en-US";
    utterance.rate = 0.86;
    const finish = (next: SpeechState) => {
      if (active.current?.utterance !== utterance) return;
      window.clearTimeout(active.current.timer);
      active.current = null;
      setSpeech(next);
    };
    utterance.onstart = () => {
      if (active.current?.utterance !== utterance) return;
      window.clearTimeout(active.current.timer);
      setPlayCount((count) => count + 1);
      setSpeech({ status: "speaking" });
    };
    utterance.onend = () => finish({ status: "idle" });
    utterance.onerror = (event) => finish({ status: "failed", error: event.error });

    const timer = window.setTimeout(() => {
      if (active.current?.utterance !== utterance) return;
      finish({ status: "failed", error: new Error("SPEECH_START_TIMEOUT") });
      window.speechSynthesis.cancel();
    }, 7000);
    active.current = { utterance, timer };
    setSpeech({ status: "preparing" });
    try {
      window.speechSynthesis.speak(utterance);
    } catch (error) {
      finish({ status: "failed", error });
    }
  }

  return { speech, play, stopSpeech, playCount, playing: speech.status === "preparing" || speech.status === "speaking" };
}

function ListeningActivity({ activity, disabled, onSubmit }: ActivityProps<"listen_dispatch">) {
  const [selections, setSelections] = useState<string[]>([]);
  const [showTranscript, setShowTranscript] = useState(false);
  const [usedTranscript, setUsedTranscript] = useState(false);
  const transcriptId = useId();
  const { speech, play, stopSpeech, playCount, playing } = useSpeechPlayback(disabled);

  function choose(id: string) {
    setSelections((current) => {
      if (current.includes(id)) return current.filter((value) => value !== id);
      return current.length < activity.count ? [...current, id] : current;
    });
  }

  const answer = selections.length === activity.count && (playCount > 0 || usedTranscript)
    ? { selections, replayCount: Math.min(100, Math.max(0, playCount - 1)), usedTranscript } : null;
  return (
    <ActivityPanel title="听力调度" hint={`听英语指令，按顺序选择 ${activity.count} 项。`}
      answer={answer} disabled={disabled} onSubmit={(response) => { stopSpeech(); onSubmit(response); }}>
      <div className={styles.audioPanel}>
        <div className={styles.audioActions}>
          <button type="button" className={styles.audioButton} onClick={playing ? stopSpeech : () => play(activity.audioText)}
            disabled={speech.status === "unsupported"}>
            <Volume2 size={22} aria-hidden="true" />
            {playing ? "停止播放" : playCount > 0 ? "再听一遍" : "播放指令"}
          </button>
          <button type="button" aria-expanded={showTranscript} aria-controls={transcriptId}
            onClick={() => {
              if (!showTranscript) setUsedTranscript(true);
              setShowTranscript(!showTranscript);
            }}>
            {showTranscript ? "收起文字指令" : "查看文字指令"}
          </button>
        </div>
        <div role="status" className={styles.audioStatus}>
          {speech.status === "unsupported" && "此浏览器无法朗读。可以查看文字指令继续作答。"}
          {speech.status === "failed" && (speech.error === "language-unavailable" || speech.error === "voice-unavailable"
            ? "没有找到可用的英语语音。可以查看文字指令继续作答。"
            : "语音暂时无法播放。可以重试，或查看文字指令。")}
          {speech.status === "preparing" && "正在准备语音…"}
        </div>
        <div id={transcriptId} hidden={!showTranscript}>
          {showTranscript && <p className={styles.prompt} lang="en">{activity.audioText}</p>}
        </div>
      </div>
      <fieldset className={styles.group}>
        <legend>按听到的顺序选择</legend>
        <p className={styles.note} role="status">已选 {selections.length} / {activity.count} 项。再次点击可以取消。</p>
        <div className={styles.options}>
          {activity.choices.map((choice) => {
            const index = selections.indexOf(choice.id);
            return <ChoiceButton key={choice.id} choice={choice} selected={index >= 0} onSelect={choose}
              order={index >= 0 ? index + 1 : undefined} disabled={index < 0 && selections.length >= activity.count} />;
          })}
        </div>
      </fieldset>
    </ActivityPanel>
  );
}

function ReadAloud({ text, label, playback }: {
  text: string;
  label: string;
  playback: ReturnType<typeof useSpeechPlayback>;
}) {
  const { speech, playing, play, stopSpeech } = playback;
  return (
    <div className={styles.audioActions}>
      <button type="button" onClick={playing ? stopSpeech : () => play(text)} disabled={speech.status === "unsupported"}>
        <Volume2 size={18} aria-hidden="true" />
        {playing ? "停止朗读" : label}
      </button>
      <p role="status" className={styles.audioStatus}>
        {speech.status === "unsupported" && "此浏览器无法朗读。"}
        {speech.status === "failed" && "语音暂时无法播放，可以重试。"}
      </p>
    </div>
  );
}

function DialogueActivity({ activity, disabled, onSubmit }: ActivityProps<"dialogue_partner">) {
  const [first, setFirst] = useState<string | null>(null);
  const [second, setSecond] = useState<string | null>(null);
  const playback = useSpeechPlayback(disabled);
  const branch = first !== null && Object.hasOwn(activity.branches, first) ? activity.branches[first] : undefined;
  const currentSpeech = branch ?? activity;
  return (
    <ActivityPanel title="对话搭档" hint="读一读对方说的话，选出你会怎么回答。"
      answer={first && second && branch ? { selections: [first, second] } : null} disabled={disabled} onSubmit={onSubmit}>
      <p className={styles.bubble} lang="en">{activity.line}</p>
      <ReadAloud label="朗读对话和选项" text={[currentSpeech.line, ...currentSpeech.choices.map(choice => choice.label)].join(" ")} playback={playback} />
      <ChoiceGroup label="第一句回应" choices={activity.choices} selected={first} onSelect={(id) => {
        if (id !== first) { playback.stopSpeech(); setFirst(id); setSecond(null); }
      }} />
      <div className={styles.followUp}>
        <div aria-live="polite">
          {branch && <p className={styles.bubble} lang="en">{branch.line}</p>}
          {first && !branch && <p className={styles.note}>这句暂时无法接续。请选择另一句回应。</p>}
        </div>
        {branch && <ChoiceGroup label="接下来怎么回答" choices={branch.choices} selected={second} onSelect={setSecond} />}
      </div>
    </ActivityPanel>
  );
}

const TILE_TRANSFER_TYPE = "application/x-wordspire-tile";

function SentenceActivity({ activity, disabled, onSubmit }: ActivityProps<"sentence_repair">) {
  const [selections, setSelections] = useState<string[]>([]);
  const reorderHintId = useId();
  const arranged = selections.map((id) => activity.tiles.find((tile) => tile.id === id)!);

  function toggleTile(id: string) {
    setSelections((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  }

  function placeTile(id: string, position: number) {
    setSelections((current) => {
      const next = current.filter((value) => value !== id);
      next.splice(Math.max(0, Math.min(next.length, position)), 0, id);
      return next;
    });
  }

  function startDrag(event: DragEvent<HTMLButtonElement>, id: string) {
    if (disabled) { event.preventDefault(); return; }
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(TILE_TRANSFER_TYPE, id);
  }

  function allowDrop(event: DragEvent) {
    if (!disabled && event.dataTransfer.types.includes(TILE_TRANSFER_TYPE)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    }
  }

  function dropTile(event: DragEvent, position: number) {
    if (disabled || !event.dataTransfer.types.includes(TILE_TRANSFER_TYPE)) return;
    event.preventDefault();
    event.stopPropagation();
    const id = event.dataTransfer.getData(TILE_TRANSFER_TYPE);
    if (activity.tiles.some((tile) => tile.id === id)) placeTile(id, position);
  }

  return (
    <ActivityPanel title="句子修理" hint="按正确顺序点选词块，拼出完整的句子。"
      answer={selections.length === activity.tiles.length ? { selections } : null} disabled={disabled} onSubmit={onSubmit}>
      <p className={styles.prompt} lang={textLanguage(activity.scene)}>{activity.scene}</p>
      <fieldset className={styles.group}>
        <legend>我的句子</legend>
        <p id={reorderHintId} className={styles.note}>点击已放入的词块可以取回。拖动词块，或选中后按左右方向键，可以调整位置。</p>
        <div className={styles.assembly} onDragOver={allowDrop} onDrop={(event) => dropTile(event, selections.length)}>
          {arranged.length ? (
            <ol className={styles.tiles} role="list">
              {arranged.map((tile, index) => (
                <li key={tile.id}>
                  <button type="button" className={styles.placedTile} draggable={!disabled}
                    aria-describedby={reorderHintId} onDragStart={(event) => startDrag(event, tile.id)}
                    onDrop={(event) => dropTile(event, index)} onClick={() => {
                      document.getElementById(`${reorderHintId}-${tile.id}`)?.focus();
                      toggleTile(tile.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                      event.preventDefault();
                      placeTile(tile.id, index + (event.key === "ArrowLeft" ? -1 : 1));
                    }}>
                    <GripVertical size={16} aria-hidden="true" /><span lang="en">{tile.label}</span>
                  </button>
                </li>
              ))}
            </ol>
          ) : <p className={styles.note}>将词块放到这里。</p>}
        </div>
        <p className="sr-only" role="status">已放入 {selections.length} / {activity.tiles.length} 个词块。 <span lang="en">{arranged.map((tile) => tile.label).join(" ")}</span></p>
      </fieldset>
      <fieldset className={styles.group}>
        <legend>可选词块</legend>
        <div className={styles.tiles}>
          {activity.tiles.map((tile) => {
            const selected = selections.includes(tile.id);
            return <button key={tile.id} id={`${reorderHintId}-${tile.id}`} type="button" className={styles.tile} aria-pressed={selected}
              draggable={!disabled} onDragStart={(event) => startDrag(event, tile.id)} onClick={() => toggleTile(tile.id)}>
              <span lang="en">{tile.label}</span>{selected && <Check size={16} aria-hidden="true" />}
            </button>;
          })}
        </div>
      </fieldset>
    </ActivityPanel>
  );
}

function StoryActivity({ activity, disabled, onSubmit }: ActivityProps<"storybook_clues">) {
  const [answerId, setAnswerId] = useState<string | null>(null);
  const [frame, setFrame] = useState<string | null>(null);
  const playback = useSpeechPlayback(disabled);
  return (
    <ActivityPanel title="绘本线索" hint="读完故事，选出你的答案，再找出支持答案的画格。"
      answer={answerId && frame ? { selections: [answerId, frame] } : null} disabled={disabled} onSubmit={onSubmit}>
      <ReadAloud label="朗读故事" text={activity.frames.map(item => item.label).join(" ")} playback={playback} />
      <fieldset className={styles.group}>
        <legend>选一格作为线索</legend>
        <ol className={styles.frames} role="list">
          {activity.frames.map((item, index) => (
            <li key={item.id}>
              <ChoiceButton choice={item} selected={frame === item.id} onSelect={setFrame} frame={index + 1} />
            </li>
          ))}
        </ol>
      </fieldset>
      <p className={styles.prompt} lang={textLanguage(activity.prompt)}>{activity.prompt}</p>
      <ChoiceGroup label="选择故事答案" choices={activity.choices} selected={answerId} onSelect={setAnswerId} />
    </ActivityPanel>
  );
}

export default function ActivityQuestion({ activity, disabled, onSubmit }: ActivityControls & { activity: PublicActivity }) {
  switch (activity.kind) {
    case "listen_dispatch": return <ListeningActivity activity={activity} disabled={disabled} onSubmit={onSubmit} />;
    case "dialogue_partner": return <DialogueActivity activity={activity} disabled={disabled} onSubmit={onSubmit} />;
    case "sentence_repair": return <SentenceActivity activity={activity} disabled={disabled} onSubmit={onSubmit} />;
    case "storybook_clues": return <StoryActivity activity={activity} disabled={disabled} onSubmit={onSubmit} />;
    default: throw new Error("不支持的学习活动类型。");
  }
}
