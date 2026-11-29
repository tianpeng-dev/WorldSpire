"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowRight, BarChart3, BookOpen, Shield, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { ChildShell, ErrorState, LoadingState } from "@/components/child/ChildShell";
import { addDemoQuery, useChildQuery } from "@/components/child/useChildQuery";
import { apiOrDemo } from "@/lib/child/api";
import { DEMO_OVERVIEW } from "@/lib/child/catalog";
import type { ChildOverviewDTO } from "@/types";
import styles from "./today.module.css";

export default function ChildHomePage() {
  const { ready, demo } = useChildQuery();
  const [overview, setOverview] = useState<ChildOverviewDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!ready) return;
    setError(null);
    const controller = new AbortController();
    void apiOrDemo<{ overview: ChildOverviewDTO } | ChildOverviewDTO>(
      "/api/child/overview", DEMO_OVERVIEW, demo, { signal: controller.signal },
    )
      .then(payload => {
        if (!controller.signal.aborted) setOverview("overview" in payload ? payload.overview : payload);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("暂时无法读取学习进度。");
      });
    return () => controller.abort();
  }, [demo, ready, retry]);

  if (!ready || (!overview && !error)) {
    return <ChildShell active="home"><LoadingState label="正在读取学习进度…" /></ChildShell>;
  }
  if (error || !overview) {
    return <ChildShell active="home"><ErrorState message={error ?? undefined} onRetry={() => setRetry(value => value + 1)} /></ChildShell>;
  }

  const { child, wallet, today, weekly, currentStageId, currentStageTitle, currentStageStatus } = overview;
  const mapPath = currentStageId ? "/child/map?stageId=" + encodeURIComponent(currentStageId) : "/child/map";
  const taskLabel = currentStageStatus === "in_progress" ? "继续学习" : "查看课程";

  return (
    <ChildShell active="home">
      <section className={styles.today} aria-labelledby="today-heading">
        <header className={styles.header}>
          <div>
            <p className={styles.nickname}>{child.nickname}</p>
            <h1 id="today-heading">今日学习</h1>
          </div>
          <Link className={styles.balance} href={addDemoQuery("/child/collection", demo)}>
            <Star size={19} aria-hidden="true" /> {wallet.balance} 颗星
          </Link>
        </header>
        <section className={styles.lesson} aria-labelledby="lesson-heading">
          <div className={styles.lessonContent}>
            <BookOpen aria-hidden="true" size={26} />
            <h2 id="lesson-heading">{currentStageTitle ?? "跟着课程练英语"}</h2>
            <p className={styles.dailyCount}>今日练习 {today.completed} / {today.total} 道</p>
            <progress className={styles.progress} aria-label="今日练习题数" value={today.completed} max={today.total} />
            <Link className={styles.primary} href={addDemoQuery(mapPath, demo)}>
              {taskLabel}<ArrowRight size={19} aria-hidden="true" />
            </Link>
          </div>
          <div className={styles.art}>
            <Image src="/assets/hero-wordspire-storybook.jpg" alt="" fill sizes="(max-width: 680px) 100vw, 50vw" priority />
          </div>
        </section>
        <div className={styles.quickLinks}>
          <Link href={addDemoQuery("/child/report", demo)} className={styles.quickLink}>
            <BarChart3 aria-hidden="true" />
            <div>
              <strong>学习报告</strong>
              <p>本周掌握 {weekly.newWords} 个新词{weekly.accuracy !== null && <> · 答题正确率 {Math.round(weekly.accuracy * 100)}%</>}</p>
            </div>
            <ArrowRight size={18} aria-hidden="true" />
          </Link>
          <Link href={addDemoQuery("/child/battle", demo)} className={styles.quickLink}>
            <Shield aria-hidden="true" />
            <div><strong>去对战</strong><p>与小塔练习，或和好友对战</p></div>
            <ArrowRight size={18} aria-hidden="true" />
          </Link>
        </div>
      </section>
    </ChildShell>
  );
}
