"use client";

import { useRouter } from "next/navigation";
import { ChildShell, LoadingState, WSButton, WSCard, WSLinkButton } from "@/components/child/ChildShell";
import { addQuery, useChildQuery } from "@/components/child/useChildQuery";

export default function WrongPage() {
  const router = useRouter();
  const { ready, demo, params } = useChildQuery();

  if (!ready) return <ChildShell active="map"><LoadingState label="正在读取答案…" /></ChildShell>;
  const sessionId = params?.get("sessionId");
  const index = Number(params?.get("index") ?? 0);
  const word = params?.get("word");
  const translation = params?.get("translation");
  if (!word || !translation || !sessionId) {
    return <ChildShell active="map"><WSLinkButton href="/child/map">返回课程</WSLinkButton></ChildShell>;
  }
  const correctVisual = params?.get("correctVisual");
  const isOffline = params?.get("offline") === "1";
  const isComplete = params?.get("complete") === "1";
  const review = params?.get("mode") === "review";
  const mapPath = review ? "/child/map?view=review" : "/child/map";
  const nextHref = isComplete ? addQuery("/child/play/complete", { sessionId }, demo)
    : addQuery("/child/play", { sessionId, index, stageId: params?.get("stageId") ?? undefined }, demo);
  const nextLabel = isComplete ? "查看练习结果" : demo ? "重试这道题" : "下一题";

  return (
    <ChildShell active={review ? "review" : "map"}>
      <section className="feedback-screen" aria-live="polite">
        <div className="feedback-mascot">
          <img src="/assets/mascot-word-spirit.jpg" className="ws-mascot" alt="小塔" />
        </div>
        <h1 className="ws-title">看看正确答案</h1>
        <WSCard className="feedback-hint">
          <p className="hint-label">正确答案是</p>
          <p className="hint-answer">{correctVisual && <span aria-hidden="true">{correctVisual} </span>}{word}</p>
          <p className="translation">{translation}</p>
        </WSCard>
        {isOffline ? <p className="voice-guide-note" role="status">这次答案已保存在本机，联网后会自动同步。</p> : null}
        <WSButton type="button" onClick={() => router.push(isOffline ? mapPath : nextHref)}>{isOffline ? "返回课程" : nextLabel}</WSButton>
      </section>
    </ChildShell>
  );
}
