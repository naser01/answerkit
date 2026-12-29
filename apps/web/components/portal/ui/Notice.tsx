import styles from "./ui.module.css";

/**
 * What an action said, from the address (?notice=): shown in the page
 * without JavaScript; with it, the toaster says it instead and this is
 * hidden.
 */
export default function Notice({ text }: { text?: string | string[] }) {
  if (typeof text !== "string" || !text) return null;
  return (
    <p className={styles.notice} role="status">
      {text}
    </p>
  );
}
