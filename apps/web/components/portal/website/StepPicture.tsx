import styles from "./website.module.css";
import { instance } from "@/instance.config";

/* ---------------------------------------------------------------
   A picture of where to click, for a step of a guided connection: a drawn outline of the screen (its menu, the panel
   that opens, the field or button), with the thing to click in lime.
   Drawn, not screenshots, so a host's redesign doesn't make it lie
   about colours or layout, only about names, which are written out.
   --------------------------------------------------------------- */

type Picture = {
  label: string;
  menu: string[];
  /** The menu item to click (lime), and an item under it, opened. */
  active?: number;
  sub?: string;
  title: string;
  rows: string[];
  /** A row to look for (outlined in lime). */
  mark?: number;
  button?: string;
  /** What to click: the menu, a row or the button. */
  click: "menu" | "row" | "button";
};

const PICTURES = {
  "wp-profile": {
    label: "WordPress admin: Users, then Profile, then the Application Passwords section near the bottom",
    menu: ["Dashboard", "Posts", "Media", "Pages", "Users", "Settings"],
    active: 4,
    sub: "Profile",
    title: "Profile",
    rows: ["Name", "Contact info", "Account management", "Application Passwords"],
    mark: 3,
    click: "menu",
  },
  "wp-password": {
    label: `In Application Passwords: type ${instance.name} as the name, then Add New Application Password`,
    menu: ["Dashboard", "Posts", "Media", "Pages", "Users", "Settings"],
    active: 4,
    sub: "Profile",
    title: "Application Passwords",
    rows: [`New Application Password Name: ${instance.name}`],
    mark: 0,
    button: "Add New Application Password",
    click: "button",
  },
  "webflow-settings": {
    label: "Webflow site settings: Apps & integrations, then API access",
    menu: ["General", "Publishing", "SEO", "Forms", "Apps & integrations", "Custom code"],
    active: 4,
    title: "API access",
    rows: ["Site API tokens"],
    button: "Generate API token",
    click: "button",
  },
  "webflow-token": {
    label: "The new token's permissions: CMS read and write, Sites read-only, Assets read and write, then Generate token",
    menu: ["General", "Publishing", "SEO", "Forms", "Apps & integrations", "Custom code"],
    active: 4,
    title: "New API token",
    rows: [`Name: ${instance.name}`, "CMS: Read and write", "Sites: Read-only", "Assets: Read and write"],
    mark: 1,
    button: "Generate token",
    click: "button",
  },
  "gsc-users": {
    label: "Search Console: Settings, then Users and permissions, then Add user",
    menu: ["Overview", "Performance", "URL inspection", "Pages", "Sitemaps", "Settings"],
    active: 5,
    title: "Users and permissions",
    rows: ["Email address", "Permission: Restricted"],
    mark: 0,
    button: "Add user",
    click: "button",
  },
  "ga-access": {
    label: "Google Analytics: Admin, then Property access management, then Add users, as a Viewer",
    menu: ["Home", "Reports", "Explore", "Advertising", "Admin"],
    active: 4,
    title: "Property access management",
    rows: ["Email address", "Role: Viewer"],
    mark: 0,
    button: "Add",
    click: "button",
  },
} satisfies Record<string, Picture>;

export type PictureName = keyof typeof PICTURES;

const W = 320;
const H = 168;

export default function StepPicture({ name }: { name: PictureName }) {
  const picture: Picture = PICTURES[name];
  const menuX = 10;
  const menuW = 96;
  const panelX = menuX + menuW + 10;
  const panelW = W - panelX - 10;
  const rowsTop = 60;
  return (
    <svg className={styles.picture} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={picture.label}>
      {/* The window */}
      <rect x="0.5" y="0.5" width={W - 1} height={H - 1} rx="8" className={styles.pWindow} />
      <line x1="0" y1="18" x2={W} y2="18" className={styles.pLine} />
      {[0, 1, 2].map((dot) => (
        <circle key={dot} cx={12 + dot * 9} cy="9.5" r="2.6" className={styles.pDot} />
      ))}
      {/* The menu */}
      {picture.menu.map((item, index) => {
        const y = 28 + index * 19 + (picture.sub && picture.active !== undefined && index > picture.active ? 17 : 0);
        const on = index === picture.active;
        return (
          <g key={item}>
            <rect x={menuX} y={y} width={menuW} height="15" rx="4" className={on ? (picture.click === "menu" && !picture.sub ? styles.pClick : styles.pOn) : styles.pOff} />
            <text x={menuX + 7} y={y + 10.5} className={on ? styles.pTextOn : styles.pText}>
              {item}
            </text>
            {on && picture.sub && (
              <g>
                <rect x={menuX + 10} y={y + 18} width={menuW - 10} height="14" rx="4" className={picture.click === "menu" ? styles.pClick : styles.pOn} />
                <text x={menuX + 17} y={y + 28} className={styles.pTextOn}>
                  {picture.sub}
                </text>
              </g>
            )}
          </g>
        );
      })}
      {/* The panel */}
      <rect x={panelX} y="28" width={panelW} height={H - 38} rx="6" className={styles.pPanel} />
      <text x={panelX + 10} y="46" className={styles.pTitle}>
        {picture.title}
      </text>
      {picture.rows.map((row, index) => {
        const y = rowsTop + index * 22;
        return (
          <g key={row}>
            <rect x={panelX + 10} y={y} width={panelW - 20} height="16" rx="4" className={index === picture.mark ? styles.pMark : styles.pField} />
            <text x={panelX + 16} y={y + 11} className={styles.pText}>
              {row.length > 34 ? `${row.slice(0, 33)}…` : row}
            </text>
          </g>
        );
      })}
      {picture.button && (
        <g>
          <rect x={panelX + 10} y={rowsTop + picture.rows.length * 22 + 4} width={Math.min(panelW - 20, picture.button.length * 5.4 + 18)} height="18" rx="5" className={picture.click === "button" ? styles.pClick : styles.pOn} />
          <text x={panelX + 19} y={rowsTop + picture.rows.length * 22 + 16.5} className={styles.pTextOn}>
            {picture.button}
          </text>
        </g>
      )}
      {/* The pointer, on what to click */}
      <Pointer picture={picture} panelX={panelX} rowsTop={rowsTop} menuX={menuX} menuW={menuW} />
    </svg>
  );
}

function Pointer({ picture, panelX, rowsTop, menuX, menuW }: { picture: Picture; panelX: number; rowsTop: number; menuX: number; menuW: number }) {
  let x: number;
  let y: number;
  if (picture.click === "button" && picture.button) {
    x = panelX + 10 + Math.min(150, picture.button.length * 5.4 + 18) - 12;
    y = rowsTop + picture.rows.length * 22 + 14;
  } else if (picture.click === "menu" && picture.active !== undefined) {
    x = menuX + menuW - 16;
    y = 28 + picture.active * 19 + (picture.sub ? 28 : 10);
  } else {
    x = panelX + 60;
    y = rowsTop + (picture.mark ?? 0) * 22 + 10;
  }
  return <path d={`M${x} ${y} l0 13 l3.4 -3.2 l2.6 5.6 l2.2 -1 l-2.6 -5.4 l4.6 -0.4 z`} className={styles.pPointer} />;
}
