"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  LockKeyhole,
  Play,
  RotateCcw,
  Star,
} from "lucide-react";
import { ChildShell, EmptyState, ErrorState, LoadingState } from "@/components/child/ChildShell";
import { addQuery, useChildQuery } from "@/components/child/useChildQuery";
import { ApiError, apiRequest } from "@/lib/child/api";
import { DEMO_STAGES } from "@/lib/child/catalog";
import { getLocalSession, saveLocalSession } from "@/store/local-db";
import type { ChildCourseDTO, LearningSessionDTO, StageSummaryDTO } from "@/types";
import styles from "./course-map.module.css";

const PREVIEW_COURSES: ChildCourseDTO[] = [{
  id: "course-fruit-kingdom",
  title: "水果王国",
  units: [{ id: "unit-fruit-kingdom", title: "认识水果", order: 1, stages: DEMO_STAGES }],
}];

const STAGE_LABELS = {
  locked: { status: "未解锁", action: null, icon: LockKeyhole },
  unlocked: { status: "可以开始", action: "开始练习", icon: Play },
  in_progress: { status: "进行中", action: "继续学习", icon: ArrowRight },
  completed: { status: "已完成", action: "复习本关", icon: RotateCcw },
} satisfies Record<StageSummaryDTO["status"], unknown>;

function summarizeCourse(course: ChildCourseDTO) {
  const stages = course.units.flatMap((unit) => unit.stages);
  return {
    course,
    total: stages.length,
    completed: stages.filter((stage) => stage.status === "completed").length,
    activeUnit: course.units.find((unit) => unit.stages.some((stage) => stage.status === "in_progress")),
    nextUnit: course.units.find((unit) => unit.stages.some((stage) => stage.status === "unlocked")),
  };
}

function courseHref(courseId: string, demo: boolean, review: boolean, unitId?: string) {
  return addQuery("/child/map", { courseId, unitId, view: review ? "review" : undefined }, demo);
}

function stageAnchorId(stageId: string) {
  return `course-stage-${stageId}`;
}

function requestMessage(error: unknown, action: "catalog" | "stage") {
  if (error instanceof ApiError) {
    if (error.status === 0) return "暂时连不上网络，请联网后再试。";
    if (error.status === 401) return "登录已过期，请重新登录。";
    if (error.message === "PRIMARY_DEVICE_REQUIRED") return "请在原来绑定的浏览器中练习。";
    if (["STAGE_LOCKED", "STAGE_COMPLETED", "STAGE_NOT_FOUND", "STAGE_REVIEW_REQUIRES_COMPLETION"].includes(error.message)) {
      return "关卡状态已更新，请刷新课程。";
    }
    if (error.message === "STAGE_EMPTY") return "这关的练习还没准备好，可以先练习其他关卡。";
  }
  return action === "catalog" ? "暂时无法打开课程，请重试。" : "暂时无法打开这关，请重试。";
}

export default function MapPage() {
  const { ready, demo, params } = useChildQuery();
  const review = params?.get("view") === "review";

  return (
    <ChildShell active={review ? "review" : "map"}>
      <div className={styles.page}>
        <h1 className={styles.title}>{review ? "复习" : "课程"}</h1>
        {ready ? (
          <CourseMap
            key={demo ? "preview" : "account"}
            demo={demo}
            review={review}
            courseId={params?.get("courseId")}
            unitId={params?.get("unitId")}
            stageId={params?.get("stageId")}
          />
        ) : <LoadingState label="正在打开课程…" />}
      </div>
    </ChildShell>
  );
}

type CatalogState =
  | { status: "loading" }
  | { status: "ready"; courses: ChildCourseDTO[] }
  | { status: "error"; error: unknown };

function CourseMap({ demo, review, courseId, unitId, stageId }: {
  demo: boolean;
  review: boolean;
  courseId?: string | null;
  unitId?: string | null;
  stageId?: string | null;
}) {
  const router = useRouter();
  const [catalog, setCatalog] = useState<CatalogState>(demo ? { status: "ready", courses: PREVIEW_COURSES } : { status: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [starting, setStarting] = useState<string | null>(null);
  const [stageError, setStageError] = useState<{ stageId: string; error: unknown } | null>(null);
  const pendingStart = useRef<AbortController | null>(null);

  const courses = catalog.status === "ready" ? catalog.courses.map(summarizeCourse) : [];
  const visibleCourses = review ? courses.filter(({ completed }) => completed > 0) : courses;
  const hasTargetStage = (stage: StageSummaryDTO) => stage.id === stageId && (!review || stage.status === "completed");
  const targetCourse = stageId ? visibleCourses.find(({ course }) =>
    course.units.some((item) => item.stages.some(hasTargetStage)),
  ) : undefined;
  const selected = targetCourse
    ?? visibleCourses.find(({ course }) => course.id === courseId)
    ?? visibleCourses.find(({ activeUnit }) => activeUnit)
    ?? visibleCourses.find(({ completed, nextUnit }) => completed > 0 && nextUnit)
    ?? visibleCourses.find(({ nextUnit }) => nextUnit)
    ?? visibleCourses[0];
  const units = selected?.course.units ?? [];
  const visibleUnits = review ? units.filter((item) => item.stages.some((stage) => stage.status === "completed")) : units;
  const unit = (targetCourse && visibleUnits.find((item) => item.stages.some(hasTargetStage)))
    ?? visibleUnits.find((item) => item.id === unitId)
    ?? (review ? undefined : selected?.activeUnit ?? selected?.nextUnit)
    ?? visibleUnits[0];
  const visibleStages = review ? unit?.stages.filter((stage) => stage.status === "completed") : unit?.stages;
  const anchorId = targetCourse && stageId ? stageAnchorId(stageId) : undefined;

  useEffect(() => {
    if (!anchorId) return;
    const stage = document.getElementById(anchorId);
    stage?.focus({ preventScroll: true });
    stage?.scrollIntoView({ block: "center" });
  }, [anchorId]);

  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    void apiRequest<{ courses: ChildCourseDTO[] }>("/api/child/courses", { signal: controller.signal, cache: "no-store" })
      .then(({ courses }) => {
        if (!controller.signal.aborted) setCatalog({ status: "ready", courses });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setCatalog({ status: "error", error });
      });
    return () => controller.abort();
  }, [demo, reloadKey]);

  useEffect(() => () => pendingStart.current?.abort(), []);

  function reloadCatalog() {
    setStageError(null);
    setCatalog({ status: "loading" });
    setReloadKey((value) => value + 1);
  }

  async function openStage(stage: StageSummaryDTO) {
    if (pendingStart.current || stage.status === "locked") return;
    const controller = new AbortController();
    pendingStart.current = controller;
    setStarting(stage.id);
    setStageError(null);

    try {
      const { session } = await apiRequest<{ session: LearningSessionDTO }>("/api/learning/sessions", {
        method: "POST",
        body: { stageId: stage.id, mode: stage.status === "completed" ? "review" : "learn" },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      if (session.question) {
        try {
          const childProfileId = window.sessionStorage.getItem("ws_child_profile_id");
          if (childProfileId) {
            const existing = await getLocalSession(session.id);
            await saveLocalSession({
              id: session.id,
              childProfileId,
              stageId: session.stageId,
              mode: session.mode,
              startedAt: existing?.startedAt ?? Date.now(),
              endedAt: null,
              durationSec: 0,
              currentIndex: session.currentIndex,
              totalQuestions: session.totalQuestions,
              earnedStars: session.earnedStars,
              syncStatus: "synced",
            });
          }
          window.sessionStorage.setItem(`ws_session_${session.id}`, JSON.stringify(session));
          window.sessionStorage.setItem(`ws_question_${session.id}`, JSON.stringify(session.question));
        } catch (error) {
          // eslint-disable-next-line no-console -- 保留本地存储错误，已创建的会话仍可在线使用。
          console.warn("无法缓存本次学习会话。", error);
        }
      }

      if (!controller.signal.aborted) {
        router.push(addQuery(session.question ? "/child/play" : "/child/play/complete", { sessionId: session.id }));
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      pendingStart.current = null;
      setStarting(null);
      setStageError({ stageId: stage.id, error });
    }
  }

  if (catalog.status === "loading") return <LoadingState label="正在打开课程…" />;
  if (catalog.status === "error") {
    return <ErrorState message={requestMessage(catalog.error, "catalog")} onRetry={reloadCatalog} />;
  }

  if (!selected) {
    if (!review) return <EmptyState message="还没有可以学习的课程。" />;
    return (
      <div className={styles.emptyReview}>
        <p>还没有可以复习的关卡。完成一关后，就可以在这里复习。</p>
        <Link className={styles.action} href={addQuery("/child/map", {}, demo)}>查看课程<ArrowRight size={18} aria-hidden="true" /></Link>
      </div>
    );
  }

  const { course, total, completed } = selected;

  return (
    <>
      {demo ? <p className={styles.preview}>预览模式 · 学习记录仅供演示</p> : null}
      <div className={styles.selector}>
        <label htmlFor="course-select">选择课程</label>
        <select
          id="course-select"
          value={course.id}
          disabled={starting !== null}
          onChange={(event) => router.push(courseHref(event.currentTarget.value, demo, review), { scroll: false })}
        >
          {visibleCourses.map(({ course: item }) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </div>

      <section className={styles.course} aria-labelledby="course-title">
        <div className={styles.courseHeading}>
          <span className={styles.book}><BookOpen aria-hidden="true" size={26} /></span>
          <h2 id="course-title">{course.title}</h2>
        </div>
        {review ? <p className={styles.courseProgress}>可复习 {completed} 关</p> : total > 0 ? (
          <div className={styles.courseProgress}>
            <label htmlFor="course-progress">已完成 {completed} / {total} 关</label>
            <progress id="course-progress" value={completed} max={total} />
          </div>
        ) : null}
      </section>

      {unit ? (
        <div className={styles.path}>
          <nav aria-label="课程单元" className={styles.units}>
            <h3>单元</h3>
            <ul role="list">
              {visibleUnits.map((item) => (
                <li key={item.id}>
                  <Link
                    href={courseHref(course.id, demo, review, item.id)}
                    scroll={false}
                    aria-current={unit.id === item.id ? "location" : undefined}
                    aria-disabled={starting !== null || undefined}
                    onClick={(event) => { if (pendingStart.current) event.preventDefault(); }}
                  >
                    <span>{item.title}</span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          <section className={styles.unit} aria-labelledby="unit-title">
            <h3 id="unit-title" aria-live="polite">{unit.title}</h3>
            {unit.lessons?.length ? (
              <details className={styles.lessons}>
                <summary>查看本单元课时</summary>
                <ol>
                  {unit.lessons.map((lesson, index) => (
                    <li key={index}>
                      <span>{lesson.title}</span>
                      <small>教材文件第 {lesson.pages.join("、")} 页</small>
                    </li>
                  ))}
                </ol>
              </details>
            ) : null}
            {visibleStages?.length ? (
              <ol className={styles.stages} role="list">
                {visibleStages.map((stage) => {
                  const { status, action, icon: Icon } = STAGE_LABELS[stage.status];
                  const opening = starting === stage.id;
                  const title = `第 ${stage.order} 关 ${stage.title}`;
                  const error = stageError?.stageId === stage.id ? stageError : null;
                  const actionContent = <>{opening ? "正在打开…" : action}<Icon size={18} aria-hidden="true" /></>;

                  const stageAnchor = stageAnchorId(stage.id);

                  return (
                    <li
                      id={stageAnchor}
                      className={styles.stage}
                      key={stage.id}
                      data-status={stage.status}
                      data-target={stageAnchor === anchorId || undefined}
                      tabIndex={stageAnchor === anchorId ? -1 : undefined}
                    >
                      <span className={styles.marker} aria-hidden="true">
                        {stage.status === "completed" ? <Check size={17} /> : stage.order}
                      </span>
                      <div className={styles.stageBody}>
                        <div className={styles.stageDetails}>
                          <h4>{stage.title}<span className={styles.visuallyHidden}>，第 {stage.order} 关</span></h4>
                          <p className={styles.stageMeta}>
                            {stage.status === "locked" ? <LockKeyhole size={14} aria-hidden="true" /> : null}
                            <span>{status}</span>
                            {stage.status === "completed" ? <span className={styles.stars}><Star size={14} aria-hidden="true" />{stage.completedStars} 星</span> : null}
                          </p>
                          {stage.status === "locked" ? <p className={styles.hint}>{stage.description}</p> : null}
                        </div>
                        {action && (demo ? (
                          <Link
                            className={styles.action}
                            href={addQuery("/child/play", { stageId: stage.id, index: 0 }, true)}
                            aria-label={`${action}：${title}`}
                          >{actionContent}</Link>
                        ) : (
                          <button
                            type="button"
                            className={styles.action}
                            aria-label={`${opening ? "正在打开" : action}：${title}`}
                            aria-disabled={starting !== null || undefined}
                            onClick={() => void openStage(stage)}
                          >{actionContent}</button>
                        ))}
                      </div>
                      {error ? (
                        <div className={styles.stageError}>
                          <p role="alert">{requestMessage(error.error, "stage")}</p>
                          <button type="button" onClick={reloadCatalog}>刷新课程</button>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            ) : <EmptyState message="这个单元暂时没有关卡。" />}
            <p className={styles.visuallyHidden} role="status">{starting ? "正在打开关卡" : ""}</p>
          </section>
        </div>
      ) : <EmptyState message="这门课程暂时没有单元。" />}
    </>
  );
}
