"use client";

import { ArrowRight, BookCheck, UserRoundPlus } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { childScopedPath, FamilyError, FamilyLoading, FamilyWorkspace, formatAccuracy, useFamilyRequest } from "@/components/parent/FamilyWorkspace";
import styles from "@/components/parent/family-workspace.module.css";
import { ApiError, apiRequest } from "@/lib/child/api";
import type { ChildOverviewDTO, GuardianLink } from "@/types";

type Binding = Pick<GuardianLink, "id" | "status"> & { createdAt: string };
const invitationDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium" });

function ChildActivity({ childProfileId }: { childProfileId: string }) {
  const { state, reload } = useFamilyRequest<{ overview: ChildOverviewDTO }>(childScopedPath("/api/child/overview", childProfileId));
  if (state.status === "loading") return <FamilyLoading>正在加载学习进度…</FamilyLoading>;
  if (state.status === "error") return <FamilyError error={state.error} reload={reload} />;

  const { child, today, weekly } = state.data.overview;
  const goalMet = today.completed >= today.total;

  return (
    <>
      <section className={`${styles.panel} ${styles.activity}`} aria-labelledby="activity-heading">
        <div className={styles.panelHeading}>
          <div>
            <p className={styles.eyebrow}>{child.nickname}的学习进度</p>
            <h2 id="activity-heading">今日答题目标</h2>
          </div>
          <span className={styles.sectionIcon}><BookCheck size={22} aria-hidden="true" /></span>
        </div>
        <p className={styles.progressCount}>{today.completed}<span> / {today.total} 题</span></p>
        <progress className={styles.progress} aria-labelledby="activity-heading" value={today.completed} max={today.total} />
        <p className={styles.muted}>{goalMet ? "今日答题目标已达成。" : `距离今天的目标还有 ${today.total - today.completed} 题。`}</p>
        <p className={styles.muted}>每日北京时间 08:00 开始统计新一天的答题进度。</p>
        <div className={styles.weeklyBlock}>
          <h3>过去 7 天</h3>
          <dl className={styles.metrics}>
            <div><dt>新掌握词汇</dt><dd>{weekly.newWords} <span>个</span></dd></div>
            <div><dt>答题正确率</dt><dd>{formatAccuracy(weekly.accuracy)}</dd></div>
            <div><dt>当前连续学习</dt><dd>{child.streak} <span>天</span></dd></div>
          </dl>
        </div>
      </section>

      <section className={styles.panel} aria-labelledby="next-practice">
        <h2 id="next-practice">学习建议</h2>
        <p>{goalMet ? "今天可以请孩子用学过的一个单词说一句话，回顾刚才的练习。"
          : today.completed === 0 ? "今天还没有答题记录。可以和孩子约定一段练习时间，由孩子自主开始。"
          : "孩子已经开始练习。可以鼓励孩子按自己的节奏完成今天的答题目标。"}</p>
        <Link className={styles.textLink} href={childScopedPath("/parent/report", childProfileId)}>
          查看学习报告<ArrowRight size={16} aria-hidden="true" />
        </Link>
      </section>
    </>
  );
}

function BindingInvitations({ reloadRoster }: { reloadRoster: () => void }) {
  const invitations = useFamilyRequest<{ items: Binding[] }>("/api/bindings");
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string }>();

  function refresh() {
    invitations.reload();
    reloadRoster();
  }

  async function sendInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const code = String(new FormData(form).get("code")).trim().toUpperCase();
    setSending(true);
    setFeedback(undefined);
    try {
      const { binding } = await apiRequest<{ binding: Binding }>("/api/bindings", { method: "POST", body: { code } });
      setFeedback({ type: "success", message: binding.status === "active" ? "这名儿童已绑定。" : "绑定邀请已提交，等待孩子确认。" });
      form.reset();
      refresh();
    } catch (error) {
      setFeedback({ type: "error", message: invitationError(error) });
    } finally {
      setSending(false);
    }
  }

  const pending = invitations.state.status === "ready" ? invitations.state.data.items
    .filter(binding => binding.status === "pending")
    .sort((first, second) => second.createdAt.localeCompare(first.createdAt)) : [];

  return (
    <section id="family-binding" className={styles.panel} aria-labelledby="bindings-heading">
      <div className={styles.panelHeading}>
        <h2 id="bindings-heading">绑定邀请</h2>
        <span className={styles.sectionIcon}><UserRoundPlus size={20} aria-hidden="true" /></span>
      </div>
      <form className={styles.form} onSubmit={sendInvitation}>
        <label htmlFor="family-code">儿童账号的好友码</label>
        <p className={styles.muted} id="family-code-help">请输入儿童账号的 8 位好友码，由孩子确认绑定。</p>
        <input className={styles.field} id="family-code" name="code" required type="text" maxLength={8} pattern="[A-Za-z0-9]{8}"
          aria-describedby="family-code-help" autoCapitalize="characters" autoComplete="off" spellCheck={false} disabled={sending} />
        <button className={`${styles.button} ${styles.primaryButton}`} type="submit" disabled={sending}>
          {sending ? "正在提交…" : "发送绑定邀请"}
        </button>
        {feedback && <p role={feedback.type === "error" ? "alert" : "status"}>{feedback.message}</p>}
      </form>

      <div className={styles.pending}>
        <div className={styles.panelHeading}>
          <h3>待确认邀请</h3>
          <button className={styles.textLink} type="button" onClick={refresh} disabled={sending || invitations.state.status === "loading"}>刷新状态</button>
        </div>
        {invitations.state.status === "loading" && <p className={styles.muted} role="status">正在加载邀请…</p>}
        {invitations.state.status === "error" && <FamilyError error={invitations.state.error} reload={refresh} />}
        {invitations.state.status === "ready" && (
          pending.length === 0 ? <p className={styles.muted}>当前没有待确认的邀请。</p> : (
            <ul className={styles.pendingList}>
              {pending.map(binding => (
                <li key={binding.id}>
                  <time dateTime={binding.createdAt}>{invitationDate.format(new Date(binding.createdAt))}</time>
                  <span>等待孩子确认</span>
                </li>
              ))}
            </ul>
          )
        )}
      </div>
    </section>
  );
}

function invitationError(error: unknown) {
  if (!(error instanceof ApiError)) return "无法提交邀请，请重新加载页面后重试。";
  if (error.status === 0) return "无法连接服务器，请检查网络后重试。";
  if (error.status === 401) return "登录已失效，请重新登录家长账号。";
  if (error.status === 403) return "当前账号无法发出绑定邀请。";
  if (error.status === 429) return "邀请提交过于频繁，请稍后重试。";
  if (error.message === "FRIEND_CODE_NOT_FOUND") return "未找到这个好友码，请和孩子核对后重试。";
  return "邀请提交失败，请重试。";
}

export default function DashboardPage() {
  return (
    <FamilyWorkspace page="dashboard" description="查看孩子的练习进度、学习建议与绑定邀请。"
      aside={reloadRoster => <BindingInvitations reloadRoster={reloadRoster} />}>
      {child => <ChildActivity childProfileId={child.id} />}
    </FamilyWorkspace>
  );
}
