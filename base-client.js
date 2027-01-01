const core = require('@actions/core');
const { scan } = require('./changes');

const END_MARKER = 'END_OF_SUGGESTIONS';

/**
 * Shared continuation loop. Subclasses implement invoke(prompt), which resolves
 * to { text, truncated, usage }, where truncated means the output limit was hit.
 */
class BaseClient {
  async getCompleteResponse(initialPrompt, maxRequests, id) {
    let done = '';
    let prompt = initialPrompt;

    for (let request = 1; request <= maxRequests; request++) {
      core.info(`Making request ${request} to ${this.label}...`);
      const reservation = this.meter?.reserve(prompt, this.maxTokens);
      this.requestTokens = reservation?.maxTokens ?? this.maxTokens;
      let result;
      try {
        result = await this.invoke(prompt);
      } finally {
        reservation?.release();
      }
      const { text, truncated, usage } = result;
      this.meter?.add(usage?.input || usage?.output ? usage : reservation?.worst);

      if (!truncated) return done + text;

      // Keep only finished file blocks; the cut-off one is regenerated
      const complete = text.slice(0, scan(text, id).completeLength);
      if (!complete) {
        throw new Error('A single file change does not fit in the output limit. Increase max-tokens.');
      }
      done += complete.endsWith('\n') ? complete : `${complete}\n`;
      prompt = `${initialPrompt}\n\nPrevious response:\n${done}\nContinue with the remaining changes only. End with ${END_MARKER}.`;
    }

    // Committing part of a change set could leave the branch broken
    throw new Error(`The response was still incomplete after ${maxRequests} requests. Increase max-requests or max-tokens.`);
  }
}

module.exports = { BaseClient, END_MARKER };
