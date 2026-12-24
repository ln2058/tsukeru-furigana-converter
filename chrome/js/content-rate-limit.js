/*
Module: content-rate-limit
Purpose: Wrap chrome.runtime.sendMessage with rate-limit-aware retry logic.
Guarantees visible toast before every rate-limit throw.

Inputs:
- Furigana payloads from content-script callers.
- Rate-limit metadata returned by the background processFurigana handler.

Outputs:
- Successful background responses after transient retries.
- Thrown errors with rate-limit metadata after retries are exhausted.
- Thrown errors for refused caption text (`caption_limit`) carry the caption allowance, with no toast.

Side Effects:
- Shows toast notifications through content-ui.js helpers.
- Waits between retry attempts for transient rate limits.

Failure Modes:
- Messaging failures propagate to the caller.
- A caller-provided validity predicate can cancel stale work before a request or retry.
- Operation-owned AbortSignals cancel retry backoff promptly.
- A page refused for the day's characters (`page_limit`) shows content-plus's card and throws, with no other message.
- Unknown rate-limit types surface a generic warning toast before throwing.

Security Notes:
- Relies on content-ui.js for textContent-only toast rendering.
*/

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createRetryCancellationError() {
  const error = new Error('Furigana processing cancelled');
  error.cancelled = true;
  return error;
}

function delayWithAbort(ms, signal) {
  if (!signal) return delay(ms);
  if (signal.aborted) return Promise.reject(createRetryCancellationError());
  return new Promise((resolve, reject) => {
    let timer = null;
    const onAbort = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      signal.removeEventListener('abort', onAbort);
      reject(createRetryCancellationError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
  });
}

// While caption text waits out a rate limit: when it may be sent again (content-dom reads this).
let captionRetryAt = 0;

async function sendFuriganaWithRateLimitRetry(payload, maxRetries = 1, isValid = () => true, signal = null) {
  if (typeof maxRetries === 'function') {
    isValid = maxRetries;
    maxRetries = 3;
  }

  const assertValid = () => {
    if (signal?.aborted || isValid() === false) throw createRetryCancellationError();
  };

  const RETRYABLE_TYPES = ['request_count', 'char_rate'];
  let retries = 0;

  while (true) {
    assertValid();
    const response = await chrome.runtime.sendMessage({
      action: 'processFurigana',
      // The page's key lets a page that has started finish, whatever the day's characters.
      payload: payload.caption === true ? payload : { ...payload, pageKey: pageTextKey() },
    });
    assertValid();

    if (response?.nonceRateLimit) {
      showRateLimitToast(
        response.nonceRateLimit.rateLimitType,
        response.nonceRateLimit.retryAfter,
        response.nonceRateLimit.retryAt,
        'nonce',
      );
    }

    if (response?.success && response.processedHTML) {
      notePageAi(response.ai);
      return response;
    }

    if (response?.errorCode === 'page_limit') {
      showPageLimit(response.allowance);
      // `rateLimitType` tells callers the reader already has a message.
      throw Object.assign(new Error('Daily page characters used'), { errorCode: 'page_limit', rateLimitType: 'page_limit', operation: 'furigana' });
    }

    if (response?.errorCode === 'service_unavailable') {
      showRateLimitToast('service_unavailable', response.retryAfter, response.retryAt, response.operation || 'furigana');
    } else if (
      response?.rateLimitType
      && RETRYABLE_TYPES.includes(response.rateLimitType)
      && retries < Math.min(1, maxRetries)
    ) {
      retries += 1;
      const retryAfter = response.retryAfter || 60;
      const retryAt = Number(response.retryAt) > Date.now()
        ? Number(response.retryAt)
        : Date.now() + retryAfter * 1000;
      if (payload.caption === true) captionRetryAt = retryAt;
      const toastId = showRateLimitToast(response.rateLimitType, retryAfter, retryAt, 'furigana');
      try {
        await delayWithAbort(Math.max(0, retryAt - Date.now()), signal);
      } catch (error) {
        dismissToast(toastId);
        throw error;
      }
      assertValid();
      dismissToast(toastId);
      continue;
    }

    if (response?.rateLimitType && RETRYABLE_TYPES.includes(response.rateLimitType)) {
      showRetryExhaustedToast();
    } else if (response?.rateLimitType && ['daily_chars', 'hourly_chars'].includes(response.rateLimitType)) {
      showRateLimitToast(response.rateLimitType, response.retryAfter, response.retryAt, 'furigana');
    } else if (response?.rateLimitType) {
      showRateLimitToast(response.rateLimitType, response.retryAfter, response.retryAt, 'furigana');
    }

    const err = new Error(response?.error || 'Request failed');
    err.rateLimitType = response?.rateLimitType;
    err.retryAfter = response?.retryAfter;
    err.retryAt = response?.retryAt;
    err.status = response?.status;
    err.errorCode = response?.errorCode;
    err.operation = response?.operation || 'furigana';
    // A refused caption request carries the video caption allowance that refused it.
    if (response?.allowance) err.allowance = response.allowance;
    throw err;
  }
}
