/** Where the project lives. Every start button on the page goes here. */
export const REPO_URL = "https://github.com/grootan/veyso-oss";
export const README_URL = `${REPO_URL}#readme`;
export const SECURITY_URL = `${REPO_URL}/blob/main/SECURITY.md`;

/** The commands that get it running, in the order they are typed. */
export const QUICK_START = [
  "git clone https://github.com/grootan/veyso-oss",
  "cd veyso-oss",
  "cp .env.example .env",
  "docker compose up",
] as const;
