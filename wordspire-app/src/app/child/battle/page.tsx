"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Bot, HeartHandshake, Swords } from "lucide-react";
import {
  ChildShell,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  WSButton,
  WSCard,
} from "@/components/child/ChildShell";
import { addDemoQuery, useChildQuery } from "@/components/child/useChildQuery";
import { apiOrDemo, apiRequest } from "@/lib/child/api";
import { DEMO_BATTLE_LOBBY } from "@/lib/child/catalog";
import type { PublicDuelRoom } from "@/lib/battle/duel-contract";
import type { BattleLobbyDTO } from "@/types";

export default function BattleLobbyPage() {
  const router = useRouter();
  const { ready, demo } = useChildQuery();
  const [lobby, setLobby] = useState<BattleLobbyDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [roomCode, setRoomCode] = useState("");
  const [duelError, setDuelError] = useState<string | null>(null);
  const [isPublic, setIsPublic] = useState(false);
  const [rooms, setRooms] = useState<PublicDuelRoom[] | null>(null);
  const [roomsError, setRoomsError] = useState(false);

  useEffect(() => {
    if (!ready) return;
    void apiOrDemo<{ lobby?: BattleLobbyDTO } | BattleLobbyDTO>("/api/battle", DEMO_BATTLE_LOBBY, demo)
      .then((payload) => setLobby("lobby" in payload && payload.lobby ? payload.lobby : payload as BattleLobbyDTO))
      .catch(() => setError("对战大厅暂时没有打开，请再试一次。"));
  }, [demo, ready]);

  useEffect(() => {
    if (!ready || demo) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const result = await apiRequest<{ rooms: PublicDuelRoom[] }>("/api/battle/duel", {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        if (!controller.signal.aborted) {
          setRooms(result.rooms);
          setRoomsError(false);
        }
      } catch {
        if (!controller.signal.aborted) setRoomsError(true);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 3000);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [demo, ready]);

  async function startBattle(mode: "ai" | "parent_async") {
    if (!lobby || starting) return;
    setStarting(true);
    if (demo) {
      router.push(addDemoQuery(`/child/battle/play?battleId=demo-battle&mode=${mode}`, true));
      return;
    }
    try {
      const body = mode === "ai"
        ? { action: "create-ai", stageId: lobby.aiStageId }
        : { action: "accept-parent", battleId: lobby.parentChallenge?.battleId };
      const result = await apiRequest<{ battleId: string }>("/api/battle", { method: "POST", body });
      router.push(`/child/battle/play?battleId=${encodeURIComponent(result.battleId)}`);
    } catch {
      setStarting(false);
      setError("对战没有成功开始，请稍后再试。" );
    }
  }

  async function openDuel(mode: "create" | "code" | "public", publicId?: string) {
    if (starting) return;
    const code = roomCode.trim();
    setStarting(true);
    setDuelError(null);
    try {
      const root = "/api/battle/duel";
      const path = mode === "public" ? `${root}/${encodeURIComponent(publicId!)}/join-public`
        : mode === "code" ? `${root}/${code}/join` : root;
      const { id } = await apiRequest<{ id: string }>(path, {
        method: "POST", body: mode === "create" ? { stageId: lobby?.aiStageId, isPublic } : undefined,
      });
      router.push(`/child/battle/duel?room=${encodeURIComponent(id)}`);
    } catch {
      setStarting(false);
      setDuelError(mode === "create" ? "暂时无法创建房间，请稍后重试。"
        : mode === "code" ? "无法加入房间，请检查房间码，确认房间仍有空位。" : "这个房间暂时无法加入，请查看最新房间列表。");
    }
  }

  if (!ready || (!lobby && !error)) return <ChildShell active="battle"><LoadingState label="正在召集对手…" /></ChildShell>;
  if (error || !lobby) return <ChildShell active="battle"><ErrorState message={error ?? undefined} /></ChildShell>;

  return (
    <ChildShell active="battle">
      <section className="battle-lobby" aria-label="对战大厅">
        <PageHeader title="对战大厅" subtitle={demo ? "挑战小塔，或接受妈妈的亲子 PK" : "邀请好友、挑战小塔，或接受亲子挑战"} />
        {!demo && <WSCard className="battle-lobby-card">
          <div className="battle-card-visual"><Swords aria-hidden="true" size={72} strokeWidth={1.7} /></div>
          <h2>真人 1v1</h2>
          <p>用四位房间码邀请好友，进行十回合对战。</p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <label><input type="checkbox" checked={isPublic} onChange={event => setIsPublic(event.target.checked)} /> 在大厅公开房间</label>
            <WSButton type="button" onClick={() => void openDuel("create")} disabled={starting || !lobby.aiStageId}>创建房间</WSButton>
          </div>
          <form onSubmit={event => { event.preventDefault(); void openDuel("code"); }}>
            <label>好友的房间码 <input className="ws-input" value={roomCode}
              onChange={event => setRoomCode(event.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
              inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="off" required /></label>
            <WSButton type="submit" disabled={starting || roomCode.length !== 4}>加入房间</WSButton>
          </form>
          {duelError && <p role="alert">{duelError}</p>}
          <section className="w-full" aria-label="公开房间">
            <h3 className="font-bold">公开房间</h3>
            {roomsError && <p role="status">暂时无法更新房间列表，正在重试。</p>}
            {!rooms && !roomsError && <p>正在查找在线房间…</p>}
            {rooms?.length === 0 && !roomsError && <p>暂无在线公开房间</p>}
            {!!rooms?.length && <ul className="mt-2 grid gap-2">
              {rooms.map(room => <li key={room.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-left">
                <div>
                  <p className="font-bold">{room.nickname}的房间</p>
                  <p>{room.playerCount}/2 人 · {room.status === "playing" ? "对战中" : room.status === "finished" ? "已结束" : room.playerCount === 2 ? "等待准备" : "等待加入"}</p>
                </div>
                {room.canJoin && <WSButton type="button" disabled={starting || roomsError} onClick={() => void openDuel("public", room.id)}>加入</WSButton>}
              </li>)}
            </ul>}
          </section>
        </WSCard>}
        <WSCard className="battle-lobby-card">
          <div className="battle-card-visual"><Bot aria-hidden="true" size={72} strokeWidth={1.7} /></div>
          <h2>挑战小塔</h2>
          <p>AI 对手会按你的水平出题，离线也能玩</p>
          <WSButton type="button" onClick={() => void startBattle("ai")} disabled={starting || !lobby.aiStageId}>开始对战</WSButton>
        </WSCard>
        <WSCard className="battle-lobby-card">
          <div className="battle-card-visual"><HeartHandshake aria-hidden="true" size={72} strokeWidth={1.7} /></div>
          <h2>亲子 PK</h2>
          <p>妈妈发来挑战，接受就能开始</p>
          {lobby.parentChallenge ? (
            <WSCard className="battle-challenge">
              <p className="challenge-title">妈妈的挑战：{lobby.parentChallenge.stageTitle}</p>
              <p className="challenge-message">“{lobby.parentChallenge.message}”</p>
            </WSCard>
          ) : <EmptyState message="暂时没有待接受的亲子挑战" />}
          <WSButton type="button" onClick={() => void startBattle("parent_async")} disabled={starting || !lobby.parentChallenge}>接受挑战</WSButton>
        </WSCard>
        <div className="ws-state-panel" style={{ minHeight: 0, marginTop: 12 }}>
          <Swords aria-hidden="true" className="ws-state-icon" />
          <p>{demo ? "当前使用设计示例，对战结果和星星仅用于前端审查" : "每场对战都会由服务端记录结果和奖励"}</p>
        </div>
      </section>
    </ChildShell>
  );
}
