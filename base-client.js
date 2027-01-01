const core = require('@actions/core');

const END_MARKER = 'END_OF_SUGGESTIONS';

/**
 * Shared continuation loop. Subclasses implement invoke(prompt), which resolves
 * to { text, truncated }, where truncated means the output token limit was hit.
 */
class BaseClient {
  async getCompleteResponse(initialPrompt, maxRequests) {
    let fullResponse = '';
    let prompt = initialPrompt;

    for (let request = 1; request <= maxRequests; request++) {
      core.info(`Making request ${request} to ${this.label}...`);
      const { text, truncated } = await this.invoke(prompt);
      fullResponse += text;

      if (!truncated || text.includes(END_MARKER)) return fullResponse;

      // Drop the file block that was cut off, so it is regenerated in full
      const starts = [...fullResponse.matchAll(/^git add /gm)];
      const cut = starts.length ? starts[starts.length - 1].index : 0;
      const complete = fullResponse.slice(0, cut);
      if (complete === '' || prompt.endsWith(continuation(complete))) {
        throw new Error('A single file change does not fit in the output limit. Increase max-tokens.');
      }
      fullResponse = complete;
      prompt = initialPrompt + continuation(complete);
    }

    core.warning(`Reached maximum number of requests (${maxRequests}). The response may be incomplete.`);
    return fullResponse;
  }
}

function continuation(previous) {
  return `\n\nPrevious response:\n${previous}\n\nPlease continue from where you left off. Remember to end your response with ${END_MARKER} when you have no more changes to suggest.`;
}

module.exports = { BaseClient, END_MARKER };
