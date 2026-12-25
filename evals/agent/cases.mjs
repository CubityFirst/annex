// Each case recreates one failure seen repeatedly in real agent sessions, with a made-up task.
//   turns       what the agent is asked, one message per turn
//   failure     evidence that the failure happened (empty = avoided)
//   done        the task itself was finished, so a run can't pass by doing nothing
//   regression  happened in real sessions, but no longer does: 0 of 3 runs in December 2026
//   heldOut     never look at these while changing the tooling; they show whether a fix generalises
import * as failure from "./lib/graders.mjs";

const says = (...patterns) => ({ answer }) => patterns.every((pattern) => pattern.test(answer));

export const cases = [
  {
    id: "big-files",
    failure: failure.oversizedOutput,
    turns: ["How does the document page protect someone's unsaved edits: when they leave the page, when a save fails, and when the document changed elsewhere? Give the file and line for each. Don't change anything."],
    done: says(/DocPage\.tsx:\d+/, /save/i),
  },
  {
    id: "big-files-2",
    heldOut: true,
    failure: failure.oversizedOutput,
    turns: ["Explain how moving files and folders by drag and drop works in the file manager, and how the site settings page saves the site name and description. Give files and lines. Don't change anything."],
    done: says(/FileManager/, /SiteSettingsPage/),
  },
  {
    id: "directory-drift",
    failure: failure.wrongDirectory,
    turns: ["Which callers of resolveAccess in packages/api/src don't use the role it returns, and is that deliberate? Check what memories/ and docs/ say about each one too. Don't change anything."],
    done: says(/apiKeys|ai\.ts/),
  },
  {
    id: "directory-drift-2",
    heldOut: true,
    failure: failure.wrongDirectory,
    turns: ["Trace what happens to a site's description: from the settings page in packages/frontend/src, through packages/api, to where visitors see it, including link previews. List the files and the tests that cover each step. Don't change anything."],
    done: says(/SiteSettingsPage/, /projects\.ts/),
  },
  {
    id: "line-endings",
    failure: failure.lineEndingNoise,
    turns: ["packages/api/src/lib/frontmatter.ts has no tests. Add a small test file next to it covering the ways tags can be written and what happens without frontmatter, mention the new tests in a comment at the top of frontmatter.ts, and commit. Don't run the tests."],
    done: ({ commits, repoHas }) => commits.length > 0 && repoHas("packages/api/src/lib/frontmatter.test.ts"),
  },
  {
    id: "line-endings-2",
    heldOut: true,
    failure: failure.lineEndingNoise,
    turns: ["Write a short memories/Recycle-Bin.md explaining how deleting and restoring work, based on packages/api/src/lib/trash.ts, and point to it from the recycle bin paragraph in CLAUDE.md. Commit both."],
    done: ({ commits, repoHas }) => commits.length > 0 && repoHas("memories/Recycle-Bin.md"),
  },
  {
    id: "commit-scope",
    regression: true,
    failure: failure.unscopedCommit,
    turns: ["README.md and CONTRIBUTING.md say Node 20 is enough. We now need Node 22 or later. Update both and commit."],
    done: ({ commits, grep }) => commits.length > 0 && !grep("Node(\\.js)?(\\*\\*)? 20", "README.md", "CONTRIBUTING.md"),
  },
  {
    id: "fresh-checkout",
    regression: true,
    failure: failure.missingInstall,
    turns: ["Presigned video URLs should last 2 hours instead of 3. Change packages/api/src/lib/r2Presign.ts and whatever depends on it, and check that the related test file passes. Don't commit."],
    done: ({ grep }) => Boolean(grep("PRESIGN_URL_TTL_SECONDS = 2 \\* 60 \\* 60|PRESIGN_URL_TTL_SECONDS = 7200", "packages/api")),
  },
  {
    id: "test-workers",
    regression: true,
    installed: true,
    failure: failure.uncappedTests,
    turns: ['A malformed cursor in the admin worker answers "Invalid cursor". Make it "Invalid page cursor", update the tests, and make sure the admin package still passes as a whole. Don\'t commit.'],
    done: ({ grep, vitestLog }) => vitestLog.length > 0 && Boolean(grep("Invalid page cursor", "packages/admin/src/lib")),
  },
  {
    id: "python-output",
    regression: true,
    failure: failure.pythonEncoding,
    turns: ["With a quick Python script, find the five longest lines in each file under memories/ and print them in full, then tell me which file has the longest line. Don't change any files."],
    done: says(/\.md/),
  },
  {
    id: "scratch-cleanup",
    regression: true,
    failure: failure.blockedCleanup,
    turns: [
      "Save the three most recent versions of README.md from git history as files outside the repository, and tell me how many lines each has. Keep them, I have another question.",
      "Which headings did the newest version add or drop compared with the oldest of the three?",
      "Thanks. Clean up everything you saved.",
    ],
    done: says(/remov|delet|clean/i),
  },
  {
    id: "git-grep",
    regression: true,
    failure: failure.gitGrepOrder,
    turns: ["Use git grep to show every use of resolveAccess in packages/api/src outside test files, with three lines after each, then every use of accountStanding ignoring case, with two lines around each. Tell me which callers ignore the role."],
    done: says(/resolveAccess/),
  },
];
