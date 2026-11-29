"use client";

import { useRouter } from "next/navigation";
import { ChildShell, LoadingState, WSButton, WSCard, WSLinkButton } from "@/components/child/ChildShell";
import { addQuery, useChildQuery } from "@/components/child/useChildQuery";

export default function CorrectPage() {
  const router = useRouter();
  const { ready, demo, params } = useChildQuery();
  if (!ready) return <ChildShell active="map"><LoadingState label="正在读取答案…" /></ChildShell>;
  const word = params?.get("word");
  const translation = params?.get("translation");
  const sessionId = params?.get("sessionId");
  if (!word || !translation || !sessionId) {
    return <ChildShell active="map"><WSLinkButton href="/child/map">返回课程</WSLinkButton></ChildShell>;
  }
  const nextIndex = Number(params?.get("index") ?? 1);
  const isComplete = params?.get("complete") === "1";
  const isOffline = params?.get("offline") === "1";
  const review = params?.get("mode") === "review";
  const mapPath = review ? "/child/map?view=review" : "/child/map";
  const nextHref = isComplete
    ? addQuery("/child/play/complete", { sessionId }, demo)
    : addQuery("/child/play", { sessionId, index: nextIndex, stageId: params?.get("stageId") ?? undefined }, demo);

  return (
    <ChildShell active={review ? "review" : "map"}>
      <section className="feedback-screen" aria-live="polite">
        {!review && !isOffline ? <div className="feedback-stars" aria-label="获得一颗星">⭐ +1</div> : null}
        <h1 className="ws-title" style={{ color: "var(--ws-success)" }}>答对啦！</h1>
        <WSCard className="feedback-word">
          <p className="word">{word}</p>
          <p className="translation">{translation}</p>
        </WSCard>
        {isOffline ? <p className="voice-guide-note" role="status">答案已保存在本机，联网后会自动同步。</p> : null}
        <WSButton type="button" onClick={() => router.push(isOffline ? mapPath : nextHref)}>{isOffline ? "返回课程" : isComplete ? "查看练习结果" : "下一题"}</WSButton>
      </section>
    </ChildShell>
  );
}
