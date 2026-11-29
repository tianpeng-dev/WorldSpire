"use client";

import Link from "next/link";
import { UserRound } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChildShell, LoadingState, OptionCard, PageHeader, WSButton, WSCard } from "@/components/child/ChildShell";
import { useChildQuery } from "@/components/child/useChildQuery";
import { ApiError, apiRequest } from "@/lib/child/api";
import { DUEL_ROUNDS, type DuelPlayer, type DuelState } from "@/lib/battle/duel-contract";

const closedMessages: Record<string, string> = {
  left: "有玩家离开，房间已关闭。",
  disconnected: "有玩家长时间离线，房间已关闭。",
  waiting_timeout: "等待就绪超时，房间已关闭。",
};

function PlayerCard({ player, label, score }: { player: DuelPlayer | null; label: string; score?: number }) {
  return <div className="battle-header-player">
    <div className="battle-player-visual overflow-hidden">
      {player?.avatarUrl
        ? <img src={player.avatarUrl} alt="" className="h-full w-full object-cover" />
        : <UserRound aria-hidden="true" size={48} />}
    </div>
    <p>{label}</p>
    <p className="battle-player-name">{player?.nickname ?? "等待玩家加入"}</p>
    {player && (score === undefined
      ? <p>{player.ready ? "已准备" : "未准备"}</p>
      : <p className="battle-player-score">{score}</p>)}
  </div>;
}

function DuelRoom({ id }: { id: string }) {
  const [state, setState] = useState<DuelState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const actionInFlight = useRef(false);
  const presenceInFlight = useRef(false);
  const revision = useRef(0);
  const deadline = useRef(0);

  const request = useCallback(async (
    operation: "presence" | "ready" | "start" | "leave" | "answer" | "rematch",
    body?: { roundIndex: number; optionId: string },
    matchNumber?: number,
  ) => {
    const presence = operation === "presence";
    if (actionInFlight.current || (presence && presenceInFlight.current)) return;
    if (presence) presenceInFlight.current = true;
    else { actionInFlight.current = true; revision.current++; setPending(true); setNotice(null); }
    const currentRevision = revision.current;
    try {
      const query = matchNumber === undefined ? "" : `?match=${matchNumber}`;
      const next = await apiRequest<DuelState>(`/api/battle/duel/${encodeURIComponent(id)}/${operation}${query}`, {
        method: "POST", body, signal: AbortSignal.timeout(5000),
      });
      if (currentRevision !== revision.current) return;
      deadline.current = performance.now() + next.remainingMs;
      setSeconds(Math.ceil(next.remainingMs / 1000));
      setState(next);
      setError(null);
    } catch (cause) {
      if (currentRevision !== revision.current) return;
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
        setUnavailable(true);
        setError("无法访问这个房间，请重新登录或返回大厅。");
      } else if (cause instanceof ApiError && cause.status === 409) {
        setNotice(cause.message === "DUEL_PLAYERS_NOT_READY" ? "双方都准备好后才能开始对战。" : "操作未提交成功，正在更新房间状态。");
      } else {
        setError("暂时无法连接对战服务，正在重连。");
      }
    } finally {
      if (presence) presenceInFlight.current = false;
      else { actionInFlight.current = false; setPending(false); }
    }
  }, [id]);

  const status = state?.status;
  useEffect(() => {
    if (unavailable || status === "closed") return;
    void request("presence");
    const poll = window.setInterval(() => void request("presence"), 750);
    const clock = window.setInterval(() => setSeconds(Math.max(0, Math.ceil((deadline.current - performance.now()) / 1000))), 100);
    return () => { window.clearInterval(poll); window.clearInterval(clock); };
  }, [request, status, unavailable]);

  return <section className="battle-play" aria-label="真人对战">
    <PageHeader title="真人 1v1" />
    {error && <p role="alert">{error}</p>}
    {notice && !error && <p role="status">{notice}</p>}
    {!state && !error && <LoadingState label="正在进入房间…" />}
    {state?.status === "waiting" && <WSCard className="battle-prompt">
      {state.inviteCode && <p>房间码 <code className="text-2xl font-bold tracking-widest">{state.inviteCode}</code></p>}
      {!state.inviteCode && !state.guest && <p>请重新创建房间以获取四位房间码。</p>}
      {state.matchNumber > 1 && <p>第 {state.matchNumber} 局，请重新准备。</p>}
      <div className="battle-header" aria-label="玩家准备状态">
        <PlayerCard player={state.host} label={state.isHost ? "房主（你）" : "房主"} />
        <PlayerCard player={state.guest} label={state.isHost ? "好友" : "好友（你）"} />
      </div>
      <div className="flex flex-wrap justify-center gap-3">
        <WSButton type="button" disabled={(state.isHost ? state.host.ready : state.guest?.ready) || pending || Boolean(error)} onClick={() => void request("ready")}>准备</WSButton>
        <WSButton type="button" disabled={!state.isHost || !state.host.ready || !state.guest?.ready || pending || Boolean(error)} onClick={() => void request("start")}>开始对战</WSButton>
      </div>
      <p>{state.isHost ? "双方准备后，你可以开始对战。" : "双方准备后，等待房主开始对战。"}</p>
    </WSCard>}
    {state?.status === "playing" && state.question && <>
      <div className="battle-header" aria-label="对战玩家">
        <PlayerCard player={state.host} label={state.isHost ? "房主（你）" : "房主"} score={state.isHost ? state.score : state.opponentScore} />
        <PlayerCard player={state.guest} label={state.isHost ? "好友" : "好友（你）"} score={state.isHost ? state.opponentScore : state.score} />
      </div>
      <WSCard className="battle-prompt">
        <p>第 {state.roundIndex} / {DUEL_ROUNDS} 回合 · 剩余 {seconds} 秒</p>
        <h2 className="ws-title">{state.question.targetWord}</h2>
      </WSCard>
      <div className="battle-options" aria-label="对战答案选项">
        {state.question.options.map(option => <OptionCard key={option.id} visual={option.visual} label={option.label}
          disabled={pending || state.answered || seconds === 0 || Boolean(error)}
          onClick={() => void request("answer", { roundIndex: state.roundIndex, optionId: option.id }, state.matchNumber)} />)}
      </div>
      {(state.answered || seconds === 0) && <p role="status">等待下一回合…</p>}
    </>}
    {state?.status === "finished" && <WSCard className="battle-prompt">
      <h2>{state.result === "win" ? "你赢了！" : state.result === "loss" ? "好友获胜" : "平局"}</h2>
      <p>我的得分：{state.score}　好友得分：{state.opponentScore}</p>
      <p>赢下更多回合的一方获胜。</p>
      <WSButton type="button" disabled={pending || Boolean(error)} onClick={() => void request("rematch", undefined, state.matchNumber)}>再来一局</WSButton>
    </WSCard>}
    {state?.status === "closed" && <p role="status">{closedMessages[state.endedReason ?? ""] ?? "房间已关闭。"}</p>}
    {state && !unavailable && state.status !== "closed"
      ? <WSButton type="button" disabled={pending} onClick={() => void request("leave")}>离开房间</WSButton>
      : <Link href="/child/battle">返回对战大厅</Link>}
  </section>;
}

export default function DuelPage() {
  const { params, ready } = useChildQuery();
  const id = params?.get("room");
  return <ChildShell active="battle">
    {!ready ? <LoadingState label="正在打开房间…" /> : id ? <DuelRoom key={id} id={id} /> : <Link href="/child/battle">返回对战大厅</Link>}
  </ChildShell>;
}
