// Answerkit: the types of answerkit/llms.mjs.

export declare const VERSION: number;
/** llms.txt, made from answerkit/llms.json and the site's own posts. */
export declare function llmsText(root?: string): string;
/** llms-full.txt: the key pages' text, then every post in full. */
export declare function llmsFull(root?: string): string;
/** Every post's address without its slashes ("blog/my-post"). */
export declare function markdownPaths(root?: string): string[];
/** The Markdown copy of the post at this address, or null. */
export declare function markdownCopy(address: string, root?: string): string | null;
