import styles from "./ui.module.css";

/* ---------------------------------------------------------------
   Outlines shown the moment a page is asked for (each page folder's
   loading.tsx), shaped like the page that's coming, so the click
   answers at once and the page doesn't jump when it arrives.
   --------------------------------------------------------------- */

export function Bar({ width = "100%", height = 12, className = "" }: { width?: string | number; height?: number; className?: string }) {
  return <span className={`${styles.bar} ${className}`} style={{ width, height }} aria-hidden="true" />;
}

function Header({ meta = true }: { meta?: boolean }) {
  return (
    <div className={styles.skHeader}>
      <Bar width={96} height={10} />
      <Bar width="min(26rem, 70%)" height={26} />
      {meta && <Bar width="min(18rem, 50%)" height={12} />}
    </div>
  );
}

function Card({ lines = 3, tall = false }: { lines?: number; tall?: boolean }) {
  return (
    <div className={`${styles.skCard} ${tall ? styles.skTall : ""}`}>
      <Bar width="40%" height={14} />
      {Array.from({ length: lines }, (_, index) => (
        <Bar key={index} width={`${92 - ((index * 17) % 30)}%`} />
      ))}
    </div>
  );
}

function Rows({ count = 6 }: { count?: number }) {
  return (
    <div className={styles.skCard}>
      <Bar width="30%" height={14} />
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className={styles.skRow}>
          <div className={styles.skRowMain}>
            <Bar width={`${70 - ((index * 13) % 25)}%`} />
            <Bar width="28%" height={10} />
          </div>
          <Bar width={84} height={22} className={styles.skPill} />
        </div>
      ))}
    </div>
  );
}

function Tiles({ count = 4 }: { count?: number }) {
  return (
    <div className={styles.skTiles}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className={styles.skCard}>
          <Bar width="50%" height={12} />
          <Bar width="40%" height={30} />
          <Bar width="70%" height={10} />
        </div>
      ))}
    </div>
  );
}

export type SkeletonKind = "home" | "list" | "article" | "report" | "form" | "table" | "dashboard" | "cards";

/** A page's outline while it loads. */
export function PageSkeleton({ kind }: { kind: SkeletonKind }) {
  return (
    <div className={styles.skPage} aria-busy="true" aria-label="Loading">
      {kind === "home" && (
        <>
          <Header />
          <Tiles />
          <div className={styles.skColumns}>
            <Rows count={3} />
            <Rows count={4} />
          </div>
        </>
      )}
      {kind === "dashboard" && (
        <>
          <Header />
          <Tiles count={3} />
          <div className={styles.skColumns}>
            <Card lines={5} tall />
            <Card lines={4} />
          </div>
          <Rows count={5} />
        </>
      )}
      {kind === "list" && (
        <>
          <Header />
          <Rows count={2} />
          <Rows count={7} />
        </>
      )}
      {kind === "article" && (
        <>
          <Header />
          <div className={styles.skArticle}>
            <div className={styles.skCard}>
              {Array.from({ length: 14 }, (_, index) => (
                <Bar key={index} width={index % 5 === 0 ? "45%" : `${96 - ((index * 11) % 20)}%`} height={index % 5 === 0 ? 16 : 11} />
              ))}
            </div>
            <div className={styles.skRail}>
              <Card lines={2} />
              <Card lines={3} />
              <Card lines={4} />
            </div>
          </div>
        </>
      )}
      {kind === "report" && (
        <>
          <Header meta={false} />
          <div className={styles.skChips}>
            {Array.from({ length: 3 }, (_, index) => (
              <Bar key={index} width={72} height={28} className={styles.skPill} />
            ))}
          </div>
          <Tiles count={5} />
          <Card lines={6} tall />
        </>
      )}
      {kind === "form" && (
        <>
          <Header />
          <Card lines={3} />
          <Card lines={5} tall />
          <Card lines={3} />
        </>
      )}
      {kind === "cards" && (
        <>
          <Header />
          <div className={styles.skTiles}>
            <Card lines={5} tall />
            <Card lines={5} tall />
            <Card lines={5} tall />
          </div>
        </>
      )}
      {kind === "table" && (
        <>
          <Header />
          <div className={styles.skCard}>
            {Array.from({ length: 9 }, (_, index) => (
              <div key={index} className={styles.skTableRow}>
                <Bar width="22%" />
                <Bar width="12%" />
                <Bar width="10%" />
                <Bar width="10%" />
                <Bar width="14%" />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
