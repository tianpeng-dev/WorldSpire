"use client";

import { CalendarDays } from "lucide-react";
import { childScopedPath, FamilyError, FamilyLoading, FamilyWorkspace, formatAccuracy, useFamilyRequest } from "@/components/parent/FamilyWorkspace";
import styles from "@/components/parent/family-workspace.module.css";
import type { ReportWithAbilityStats } from "@/lib/report/ability-report";

const reportPeriod = "优先展示最近生成的周报。尚无已生成的周报时，展示过去 7 天的记录。";

function ChildReport({ childProfileId }: { childProfileId: string }) {
  const { state, reload } = useFamilyRequest<{ report: ReportWithAbilityStats }>(childScopedPath("/api/report", childProfileId));
  if (state.status === "loading") return <FamilyLoading>正在加载学习报告…</FamilyLoading>;
  if (state.status === "error") return <FamilyError error={state.error} reload={reload} />;

  const { report } = state.data;
  if (report.status === "empty") {
    return (
      <section className={styles.state}>
        <h2>报告周期内还没有学习记录</h2>
        <p>孩子完成练习并同步记录后，可以回来查看学习报告。</p>
        <p className={styles.muted}>{reportPeriod}</p>
        <button className={styles.button} type="button" onClick={reload}>重新加载</button>
      </section>
    );
  }

  if (report.status === "generating") {
    return (
      <section className={styles.state}>
        <h2>报告正在生成</h2>
        <p>请稍后重新加载，查看生成结果。</p>
        <button className={styles.button} type="button" onClick={reload}>重新加载</button>
      </section>
    );
  }

  const { overview, abilities, achievements, summary, totalTimeMin } = report;
  const abilityRows = report.abilityStats ?? abilities.map(({ key, label, value }) => ({ key, label, independentAccuracy: value }));
  return (
    <>
      <section className={`${styles.panel} ${styles.activity}`} aria-labelledby="report-heading">
        <div className={styles.panelHeading}>
          <h2 id="report-heading">周报摘要</h2>
          <span className={styles.sectionIcon}><CalendarDays size={22} aria-hidden="true" /></span>
        </div>
        <p className={styles.muted}>{reportPeriod}</p>
        <dl className={`${styles.metrics} ${styles.reportMetrics}`}>
          <div><dt>学习时长</dt><dd>{totalTimeMin} <span>分钟</span></dd></div>
          <div><dt>新掌握词汇</dt><dd>{overview.newWords} <span>个</span></dd></div>
          <div><dt>总正确率</dt><dd>{formatAccuracy(overview.accuracy)}</dd></div>
        </dl>
        <p className={styles.summary}>{summary}</p>
        <p className={styles.muted}>总正确率按报告周期内的全部作答计算。学习时长以整分钟计。</p>
      </section>

      <section className={styles.panel} aria-labelledby="ability-heading">
        <h2 id="ability-heading">能力表现</h2>
        {report.abilityStats && report.abilityStats.length > 0 &&
          <p className={styles.muted}>分能力正确率按独立作答计算。</p>}
        {abilityRows.length === 0 ? (
          <p className={styles.muted}>暂无分能力统计，当前数据不足以判断各项能力的掌握情况。</p>
        ) : (
          <ul className={styles.abilityList}>
            {abilityRows.map((ability, index) => (
              <li key={ability.key}>
                <div className={styles.panelHeading}>
                  <span id={`report-ability-${index}`}>{ability.label}</span>
                  <strong>{ability.independentAccuracy === null ? "暂无独立作答" : formatAccuracy(ability.independentAccuracy)}</strong>
                </div>
                {ability.independentAccuracy !== null &&
                  <meter className={styles.meter} value={ability.independentAccuracy} min={0} max={1} aria-labelledby={`report-ability-${index}`} />}
                {"independentAttemptCount" in ability && (
                  <p className={styles.muted}>
                    独立作答 {ability.independentAttemptCount} 次，答对 {ability.independentCorrectCount} 次。
                    {ability.assistedAttemptCount > 0 && `借助听力文本作答 ${ability.assistedAttemptCount} 次，答对 ${ability.assistedCorrectCount} 次。`}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {achievements.length > 0 && (
        <section className={styles.panel} aria-labelledby="achievements-heading">
          <h2 id="achievements-heading">最近成就</h2>
          <ul className={styles.achievementList}>
            {achievements.map(achievement => (
              <li key={achievement.key}><span aria-hidden="true">{achievement.visual}</span> {achievement.label}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export default function ReportPage() {
  return (
    <FamilyWorkspace page="report" description="查看所选学习档案的周报和能力表现。">
      {child => <ChildReport childProfileId={child.id} />}
    </FamilyWorkspace>
  );
}
