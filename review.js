/** Inline review comments on the lines of a pull request. */

const instruction = (id, extra) => `Review the pull request. Change nothing and write no file blocks.
For each concrete problem, write a comment on the line it is about, ordered by severity:
<<<COMMENT ${id} src/example.js:12>>>
What is wrong and a scenario where it fails.
<<<END_COMMENT ${id}>>>
Replace src/example.js:12 with the real file path, exactly as shown above, and line. Use FIRST-LAST for a range. LINE numbers count from 1 in the new version of the file, and only lines that appear in the diff can be commented on.
When the fix is a replacement of exactly those lines, add it inside the comment as a \`\`\`suggestion block.
After the comments, give a short overall verdict. Say so if you found no problems.${extra ? `\n${extra}` : ''}`;

function parseReview(response, id) {
  const comments = [];
  const pattern = new RegExp(`^<<<COMMENT ${id} (.+?):(\\d+)(?:-(\\d+))?>>>\\r?\\n([\\s\\S]*?)\\r?\\n<<<END_COMMENT ${id}>>>\\r?$`, 'gm');
  const summary = response.replace(pattern, (_, path, first, last, body) => {
    const start = Number(first);
    const end = Number(last || first);
    comments.push({ path: path.trim(), start: Math.min(start, end), line: Math.max(start, end), body: body.trim() });
    return '';
  });
  return { comments, summary: summary.replace('END_OF_SUGGESTIONS', '').trim() };
}

// Line numbers of the new file that the diff shows
function diffLines(patch = '') {
  const shown = new Set();
  let line = 0;
  for (const text of patch.split('\n')) {
    const hunk = text.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (hunk) {
      line = Number(hunk[1]);
    } else if (line && !text.startsWith('-') && !text.startsWith('\\')) {
      shown.add(line);
      line += 1;
    }
  }
  return shown;
}

/**
 * Posts comments whose lines are in the diff as a review. Returns the text of
 * those that could not be placed, so that nothing is lost.
 */
async function postReview({ octokit, owner, repo, pull_number, commit_id, changedFiles, comments, clean }) {
  const shown = new Map(changedFiles.map(f => [f.filename, diffLines(f.patch)]));
  // A model that shortens or pads a path still means one particular file
  const names = [...shown.keys()];
  for (const c of comments) {
    if (shown.has(c.path)) continue;
    const base = `/${c.path.split('/').pop()}`;
    const matches = names.filter(n => `/${n}`.endsWith(base));
    if (matches.length === 1) c.path = matches[0];
  }
  const fits = c => {
    const lines = shown.get(c.path);
    return lines && lines.has(c.start) && lines.has(c.line);
  };
  const inline = comments.filter(fits).slice(0, 30);
  let others = comments.filter(c => !inline.includes(c));

  if (inline.length) {
    try {
      await octokit.rest.pulls.createReview({
        owner, repo, pull_number, commit_id,
        event: 'COMMENT',
        comments: inline.map(c => ({
          path: c.path,
          line: c.line,
          side: 'RIGHT',
          ...(c.start !== c.line && { start_line: c.start, start_side: 'RIGHT' }),
          body: clean(c.body).slice(0, 10000)
        }))
      });
    } catch {
      others = comments;
    }
  }
  return {
    posted: comments.length - others.length,
    rest: others.map(c => `**${c.path}:${c.line}**\n${c.body}`).join('\n\n')
  };
}

module.exports = { instruction, parseReview, diffLines, postReview };
