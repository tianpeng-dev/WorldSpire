"use client";

import { BookOpen, ChevronDown, LayoutDashboard, NotebookText, Settings } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { ApiError, apiRequest } from "@/lib/child/api";
import type { ChildProfile, User } from "@/types";
import styles from "./family-workspace.module.css";

type FamilyPage = "dashboard" | "report";
type FamilyChild = Pick<ChildProfile, "id" | "age" | "grade"> & Pick<User, "nickname">;

type RequestState<T> =
  | { status: "loading" }
  | { status: "ready"; data: T }
  | { status: "error"; error: unknown };

export function useFamilyRequest<T>(path: string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ path: string; revision: number; state: RequestState<T> }>();

  useEffect(() => {
    const controller = new AbortController();
    const publish = (state: RequestState<T>) => {
      if (!controller.signal.aborted) setResult({ path, revision, state });
    };

    void apiRequest<T>(path, { cache: "no-store", signal: controller.signal }).then(
      data => publish({ status: "ready", data }),
      error => publish({ status: "error", error }),
    );

    return () => controller.abort();
  }, [path, revision]);

  const state: RequestState<T> = result?.path === path && result.revision === revision
    ? result.state
    : { status: "loading" };

  return { state, reload: () => setRevision(value => value + 1) };
}

export function childScopedPath(path: string, childProfileId: string) {
  return `${path}?${new URLSearchParams({ childProfileId })}`;
}

const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 0 });

export function formatAccuracy(value: number | null) {
  return value === null ? "暂无记录" : percent.format(value);
}

export function FamilyLoading({ children }: { children: ReactNode }) {
  return <div className={styles.state} role="status">{children}</div>;
}

export function FamilyError({ error, reload }: { error: unknown; reload: () => void }) {
  const apiError = error instanceof ApiError ? error : null;

  if (apiError?.status === 401) {
    return (
      <div className={styles.state} role="alert">
        <p>登录已失效，请重新登录家长账号。</p>
        <a className={styles.button} href="/parent/sign-in">重新登录</a>
      </div>
    );
  }

  const requestId = apiError?.details && typeof apiError.details === "object" && "requestId" in apiError.details
    ? apiError.details.requestId
    : undefined;

  return (
    <div className={styles.state} role="alert">
      <p>{apiError?.status === 403 ? "查看权限已变更，请返回概览确认绑定状态。"
        : apiError?.status === 0 ? "无法连接服务器，请检查网络后重试。"
        : "暂时无法加载数据，请重试。"}</p>
      {typeof requestId === "string" && <p className={styles.muted}>请求编号 {requestId}</p>}
      {apiError?.status === 403 && <Link className={styles.button} href="/parent/dashboard">返回概览</Link>}
      <button className={styles.button} type="button" onClick={reload}>重新加载</button>
    </div>
  );
}

const navigation = [
  { page: "dashboard", href: "/parent/dashboard", label: "概览", icon: LayoutDashboard },
  { page: "report", href: "/parent/report", label: "学习报告", icon: NotebookText },
  { page: "settings", href: "/parent/settings", label: "设置", icon: Settings },
] as const;

export function FamilyWorkspace({ page, description, children, aside }: {
  page: FamilyPage;
  description: string;
  children: (child: FamilyChild) => ReactNode;
  aside?: (reload: () => void) => ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const requested = params.get("childProfileId");
  const roster = useFamilyRequest<{ items: FamilyChild[] }>("/api/parent/children");
  const items = roster.state.status === "ready"
    ? [...roster.state.data.items].sort((first, second) => first.nickname.localeCompare(second.nickname, "zh-CN") || first.id.localeCompare(second.id))
    : [];
  const selected = requested === null ? items[0] : items.find(child => child.id === requested);

  return (
    <div className={styles.workspace}>
      <header className={styles.topbar}>
        <div className={styles.headerInner}>
          <Link className={styles.brand} href={selected ? childScopedPath("/parent/dashboard", selected.id) : "/parent/dashboard"}>
            <span className={styles.brandMark}><BookOpen size={19} aria-hidden="true" /></span>
            词灵塔<span className={styles.brandContext}>家长端</span>
          </Link>
          <nav className={styles.navigation} aria-label="家长端导航">
            {navigation.map(item => (
              <Link key={item.page}
                href={selected && item.page !== "settings" ? childScopedPath(item.href, selected.id) : item.href}
                aria-current={page === item.page ? "page" : undefined}>
                <item.icon size={17} aria-hidden="true" />{item.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>

      <main className={styles.main}>
        <header className={styles.pageHeader}>
          <div>
            <h1>{page === "dashboard" ? "家庭概览" : "学习报告"}</h1>
            <p>{description}</p>
          </div>
          {items.length > 0 && (
            <div className={styles.childControl}>
              <label htmlFor="family-child">学习档案</label>
              <div className={styles.selectWrap}>
                <select id="family-child" value={selected?.id ?? ""}
                  onChange={event => router.push(childScopedPath(pathname, event.currentTarget.value), { scroll: false })}>
                  {!selected && <option value="" disabled>请选择已绑定儿童</option>}
                  {items.map(child => <option key={child.id} value={child.id}>{child.nickname} · {child.grade || `${child.age} 岁`}</option>)}
                </select>
                <ChevronDown aria-hidden="true" size={16} />
              </div>
            </div>
          )}
        </header>

        <div className={page === "dashboard" ? styles.dashboardGrid : styles.column}>
          <div className={styles.column}>
            {roster.state.status === "loading" && <FamilyLoading>正在加载学习档案…</FamilyLoading>}
            {roster.state.status === "error" && <FamilyError error={roster.state.error} reload={roster.reload} />}
            {roster.state.status === "ready" && (
              selected ? <Fragment key={selected.id}>{children(selected)}</Fragment>
                : requested !== null ? (
                  <section className={styles.state}>
                    <h2>当前无法查看这份学习档案</h2>
                    <p>请确认绑定仍然有效，或选择其他已绑定儿童。</p>
                    <Link className={styles.button} href={pathname}>查看可用档案</Link>
                  </section>
                ) : (
                  <section className={styles.state}>
                    <h2>还没有已绑定的儿童</h2>
                    <p>孩子确认绑定邀请后，您就可以查看学习进度和报告。</p>
                    {page === "report" && <Link className={styles.button} href="/parent/dashboard#family-binding">前往绑定儿童</Link>}
                  </section>
                )
            )}
          </div>
          {aside && <aside className={styles.column} aria-label="家庭事务">{aside(roster.reload)}</aside>}
        </div>
      </main>
    </div>
  );
}
