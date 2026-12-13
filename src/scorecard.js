/**
 * College Scorecard API client with hardening features
 * @version 3.0.6
 * @author College Tools
 * @description Hardened API client with retry logic, caching, and an execution-time guard
 */

/**
 * CollegeTools.Scorecard - Hardened API client module
 * Features: exponential backoff, caching, execution-time guard
 */
var CollegeTools = CollegeTools || {};
CollegeTools.Scorecard = (function() {
  'use strict';

  // Tracks when the current fill/search operation started so long-running
  // batches stop before hitting the Apps Script execution limit. A family
  // fills 20-60 rows against an API allowing 1,000 requests/hour, so no
  // daily quota accounting is needed here -- the batch loop in colleges.js
  // already stops itself well before Apps Script's own execution ceiling.
  var executionState = {
    startTime: null,
  };

  /**
   * Checks if we're approaching execution time limits
   * @param {Object=} options - Optional shared execution options
   * @returns {boolean} True if we should continue, false if approaching limit
   * @private
   */
  function checkExecutionTimeLimit(options) {
    options = options || {};
    if (options.executionBudget) return options.executionBudget.canContinue();

    if (!executionState.startTime) {
      executionState.startTime = new Date().getTime();
      return true;
    }

    var elapsed = new Date().getTime() - executionState.startTime;
    return elapsed < CollegeTools.Config.API_CONFIG.EXECUTION_TIME_LIMIT;
  }

  /**
   * Builds a URL for the College Scorecard API with given parameters
   * @param {Object} params - Query parameters for the API
   * @returns {string} Complete API URL
   * @private
   */
  function buildUrl(params) {
    var base = CollegeTools.Config.API_CONFIG.BASE_URL;
    var arr = [];
    for (var k in params) {
      if (params.hasOwnProperty(k)) {
        arr.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
      }
    }
    return base + '?' + arr.join('&');
  }

  /**
   * Generates a cache key for API requests
   * @param {string} url - The API URL
   * @returns {string} Cache key
   * @private
   */
  function getCacheKey(url) {
    // Use URL hash for cache key, truncated for Apps Script limits
    return 'scorecard_' + Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, url))
      .replace(/[^a-zA-Z0-9]/g, '').substring(0, 200);
  }

  /**
   * Gets cached data if available and not expired
   * @param {string} cacheKey - Cache key to look up
   * @returns {Object|null} Cached data or null if not found/expired
   * @private
   */
  function getCachedData(cacheKey) {
    try {
      var cache = CacheService.getScriptCache();
      var cached = cache.get(cacheKey);
      if (cached) {
        return JSON.parse(cached);
      }
    } catch (e) {
      // Cache miss or error, continue with API call
    }
    return null;
  }

  /**
   * Stores data in cache
   * @param {string} cacheKey - Cache key
   * @param {Object} data - Data to cache
   * @private
   */
  function setCachedData(cacheKey, data) {
    try {
      var cache = CacheService.getScriptCache();
      cache.put(cacheKey, JSON.stringify(data), CollegeTools.Config.API_CONFIG.CACHE_DURATION);
      // Register the key so clearCache() can remove it explicitly
      var props = PropertiesService.getScriptProperties();
      var registry = props.getProperty('scorecard_cache_keys');
      var keys = registry ? JSON.parse(registry) : [];
      if (keys.indexOf(cacheKey) === -1) {
        keys.push(cacheKey);
        props.setProperty('scorecard_cache_keys', JSON.stringify(keys));
      }
    } catch (e) {
      // Cache storage failed, continue without caching
    }
  }

  /**
   * Calculates delay for exponential backoff
   * @param {number} attempt - Current attempt number (0-based)
   * @returns {number} Delay in milliseconds
   * @private
   */
  function calculateBackoffDelay(attempt) {
    var delay = CollegeTools.Config.API_CONFIG.RETRY_DELAY_BASE * Math.pow(2, attempt);
    return Math.min(delay, CollegeTools.Config.API_CONFIG.RETRY_DELAY_MAX);
  }

  /**
   * Determines if an HTTP status code should trigger a retry
   * @param {number} statusCode - HTTP status code
   * @returns {boolean} True if should retry
   * @private
   */
  function shouldRetry(statusCode) {
    // Retry on 5xx server errors and 429 rate limiting
    return (statusCode >= 500 && statusCode < 600) || statusCode === 429;
  }

  /**
   * Makes a single HTTP request with timeout and error handling
   * @param {string} url - URL to fetch
   * @returns {Object} Result with {success: boolean, statusCode: number, data?: Object, error?: string}
   * @private
   */
  function makeHttpRequest(url) {
    try {
      // Note: UrlFetchApp has no configurable request timeout; requests are
      // bounded by the Apps Script execution limit instead.
      var options = {
        method: 'GET',
        headers: {
          'User-Agent': 'CollegeTools/' + CollegeTools.Config.VERSION,
        },
        muteHttpExceptions: true,
      };

      var response = UrlFetchApp.fetch(url, options);
      var statusCode = response.getResponseCode();
      var body = response.getContentText();

      return {
        success: statusCode === 200,
        statusCode: statusCode,
        body: body,
      };
    } catch (e) {
      return {
        success: false,
        statusCode: 0,
        error: e.toString(),
      };
    }
  }

  /**
   * Builds request options shared by fetch() and fetchAll().
   * @returns {Object} UrlFetch request options
   * @private
   */
  function requestOptions_() {
    return {
      method: 'GET',
      headers: {
        'User-Agent': 'CollegeTools/' + CollegeTools.Config.VERSION,
      },
      muteHttpExceptions: true,
    };
  }

  /**
   * Parses one Scorecard batch response without throwing.
   * @param {HTTPResponse} response - UrlFetch response
   * @returns {Object} Parsed response summary
   * @private
   */
  function parseBatchResponse_(response) {
    try {
      var statusCode = response.getResponseCode();
      if (statusCode !== 200) {
        return {ok: false, statusCode: statusCode, error: 'HTTP ' + statusCode};
      }
      return {
        ok: true,
        statusCode: statusCode,
        data: JSON.parse(response.getContentText()),
      };
    } catch (error) {
      return {ok: false, statusCode: 0, error: error.toString()};
    }
  }

  /**
   * Executes requests in bounded concurrent waves.
   * @param {Array<Object>} requests - fetchAll request objects
   * @param {number} chunkSize - Maximum requests per wave
   * @returns {Array<HTTPResponse>} Responses in request order
   * @private
   */
  function fetchAllInChunks_(requests, chunkSize) {
    var responses = [];
    for (var i = 0; i < requests.length; i += chunkSize) {
      responses = responses.concat(UrlFetchApp.fetchAll(requests.slice(i, i + chunkSize)));
    }
    return responses;
  }

  /**
   * Fetches JSON data from a URL with retry logic, caching, and an execution-time guard
   * @param {string} url - URL to fetch
   * @param {Object} options - Options object
   * @param {boolean} options.useCache - Whether to use caching (default: true for searches)
   * @param {number} options.maxRetries - Override default retry count
   * @returns {Object} Result object with {ok: boolean, data?: Object, error?: string, fromCache?: boolean}
   * @private
   */
  function fetchJsonWithRetries(url, options) {
    options = options || {};
    var useCache = options.useCache !== false; // Default to true
    var maxRetries = options.maxRetries || CollegeTools.Config.API_CONFIG.RETRY_ATTEMPTS;

    // Check cache first if enabled
    var cacheKey = null;
    if (useCache) {
      cacheKey = getCacheKey(url);
      var cached = getCachedData(cacheKey);
      if (cached) {
        return {
          ok: true,
          data: cached,
          fromCache: true,
        };
      }
    }

    // Check execution time limit before making API call
    if (!checkExecutionTimeLimit(options)) {
      return {
        ok: false,
        error: 'Execution time limit approaching',
      };
    }

    // Attempt API call with retries
    for (var attempt = 0; attempt < maxRetries; attempt++) {
      var response = makeHttpRequest(url);

      if (response.success) {
        try {
          var data = JSON.parse(response.body);

          // Cache successful responses
          if (useCache && cacheKey) {
            setCachedData(cacheKey, data);
          }

          return {
            ok: true,
            data: data,
          };
        } catch (parseError) {
          return {
            ok: false,
            error: 'Failed to parse JSON response: ' + parseError.toString(),
          };
        }
      }

      // Check if we should retry
      if (shouldRetry(response.statusCode) && attempt < maxRetries - 1) {
        var delay = calculateBackoffDelay(attempt);
        Utilities.sleep(delay);
        continue;
      }

      // Final attempt failed
      return {
        ok: false,
        error: 'HTTP ' + response.statusCode + (response.error ? ': ' + response.error : ''),
        statusCode: response.statusCode,
      };
    }

    return {
      ok: false,
      error: 'Maximum retries exceeded',
    };
  }

  /**
   * Gets the API key from the designated sheet with validation
   * @returns {string|null} API key or null if not found
   * @private
   */
  function getApiKey() {
    var ss = SpreadsheetApp.getActive();
    var keySheet = ss.getSheetByName(CollegeTools.Config.SHEET_NAMES.API_KEY);
    if (!keySheet) {
      showApiKeySetupInstructions();
      return null;
    }

    var apiKey = (keySheet.getRange('A1').getValue()||'').toString().trim();

    // Validate API key format and warn about placeholder
    if (!apiKey) {
      showApiKeySetupInstructions();
      return null;
    }

    if (apiKey === 'your_api_key_here' || apiKey === 'DEMO_KEY' || apiKey.length < 10) {
      SpreadsheetApp.getUi().alert(
        'Invalid API Key',
        'Please replace the placeholder API key with your actual College Scorecard API key.\n\n' +
        'Get your free key at: https://api.data.gov/signup/',
        SpreadsheetApp.getUi().ButtonSet.OK,
      );
      return null;
    }

    return apiKey;
  }

  /**
   * Shows instructions for setting up the API key
   * @private
   */
  function showApiKeySetupInstructions() {
    var ui = SpreadsheetApp.getUi();
    ui.alert(
      'College Scorecard API Key Required',
      'To use College Tools, you need a free College Scorecard API key.\n\n' +
      'Setup Steps:\n' +
      '1. Go to: https://api.data.gov/signup/\n' +
      '2. Sign up for a free API key\n' +
      '3. Create a sheet named "' + CollegeTools.Config.SHEET_NAMES.API_KEY + '"\n' +
      '4. Paste your API key in cell A1\n' +
      '5. Try again!\n\n' +
      'Need help? Check the documentation.',
      ui.ButtonSet.OK,
    );
  }

  /**
   * Reads a school name from a flattened or nested Scorecard result.
   * @param {Object} result - API result
   * @returns {string} School name, or an empty string
   * @private
   */
  function resultSchoolName_(result) {
    return CollegeTools.Utils.getField(result, ['school', 'name'], 'school.name');
  }

  /**
   * Whether a failed API response is worth retrying: no status (no network), a
   * rate limit, a server error, or the execution time limit. A permanent error
   * such as a revoked key or a rejected query is not.
   * @param {Object} response - fetchJsonWithRetries result
   * @returns {boolean} True for a temporary failure
   * @private
   */
  function isTemporaryFailure_(response) {
    var status = response && response.statusCode || 0;
    return !status || status === 429 || status >= 500 ||
      (response && response.error === 'Execution time limit approaching');
  }

  /**
   * Compares school names without case or extra whitespace.
   * @param {*} value - Name to normalize
   * @returns {string} Normalized name
   * @private
   */
  function normalizeSchoolName_(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[\u2018\u2019]/g, '\'')
      .trim().replace(/\s+/g, ' ').toLowerCase();
  }

  /**
   * Moves an exact school name ahead of substring hits.
   * school.name and school.search both return every name that contains the
   * query words, and the API can order a longer substring match first.
   * Callers that keep the first row then select that substring. Exact matches
   * stay in their original relative order, as do the remaining rows.
   * @param {Array<Object>} results - API results
   * @param {string} query - Requested school name
   * @returns {Array<Object>} Results with exact names first
   * @private
   */
  function preferExactNameMatches_(results, query) {
    var target = normalizeSchoolName_(query);
    if (!target || !results || results.length < 2) return results || [];

    var exact = [];
    var rest = [];
    results.forEach(function(result) {
      if (normalizeSchoolName_(resultSchoolName_(result)) === target) exact.push(result);
      else rest.push(result);
    });
    return exact.length ? exact.concat(rest) : results;
  }

  // Detailed row fill asks for the full field list, so each name page stays
  // small. Five pages cover the reported New York University case (12 schools)
  // without scanning a large abbreviation result such as MIT.
  var NAME_MATCH_PAGE_SIZE = 5;
  var NAME_MATCH_MAX_PAGES = 5;

  /**
   * Returns the exact school from one Scorecard page, when that page has one.
   * @param {Array<Object>} results - API results
   * @param {string} query - Requested school name
   * @returns {Object|null} Exact result, or null
   * @private
   */
  function takeExactNameMatch_(results, query) {
    var ordered = preferExactNameMatches_(results || [], query);
    var target = normalizeSchoolName_(query);
    if (!ordered.length || !target) return null;
    if (normalizeSchoolName_(resultSchoolName_(ordered[0])) === target) return ordered[0];
    return null;
  }

  /**
   * Whether another name-query page can still hold an exact school.
   * @param {Object} data - Scorecard response body
   * @param {number} page - Zero-based page just read
   * @param {string} query - Requested school name
   * @returns {boolean} True when metadata.total extends past this page and the page cap,
   *   and this page holds a school whose name has every word of the typed name. Abbreviations
   *   such as "MIT" never contain the full name, so they are not paged.
   * @private
   */
  function hasAnotherNamePage_(data, page, query) {
    var results = data && data.results || [];
    var total = data && data.metadata && data.metadata.total;
    if (!results.length || typeof total !== 'number') return false;
    if ((page + 1) * NAME_MATCH_PAGE_SIZE >= total || (page + 1) >= NAME_MATCH_MAX_PAGES) return false;
    var words = normalizeSchoolName_(query).replace(/[-,.]/g, ' ').split(' ').filter(Boolean);
    return results.some(function(r) {
      var have = ' ' + normalizeSchoolName_(resultSchoolName_(r)).replace(/[-,.]/g, ' ') + ' ';
      return words.every(function(w) {
        return have.indexOf(' ' + w + ' ') !== -1;
      });
    });
  }

  /**
   * Converts ownership code to readable type
   * @param {number} code - Ownership code from API
   * @returns {string} Human-readable ownership type
   */
  function typeFromOwnership(code) {
    if (code===1) return 'Public';
    if (code===2) return 'Private (nonprofit)';
    if (code===3) return 'Private (for-profit)';
    return '';
  }

  /**
   * Searches for colleges by name with fallback strategies and caching
   * @param {string} query - Search query
   * @param {string} state - Optional state filter (2-letter code)
   * @param {Object=} options - Optional shared execution options
   * @returns {Object} Result object with colleges data
   */
  function searchColleges(query, state, options) {
    options = options || {};
    var apiKey = getApiKey();
    if (!apiKey) {
      return {ok: false, error: 'API key not found in ' + CollegeTools.Config.SHEET_NAMES.API_KEY + ' sheet'};
    }

    // Reset fallback execution timer for new operations without a shared budget.
    if (!options.executionBudget) executionState.startTime = new Date().getTime();

    // Shared request pieces
    var baseParams = {
      'api_key': apiKey,
      'per_page': CollegeTools.Config.API_CONFIG.PER_PAGE,
      'fields': 'id,school.name,school.city,school.state,school.ownership,school.school_url',
      'school.operating': 1,
    };
    if (state && /^[A-Z]{2}$/.test(state)) {
      baseParams['school.state'] = state;
    }

    // Try multiple search strategies
    var attempts = [
      // 1. Fuzzy search
      (function() {
        var p = JSON.parse(JSON.stringify(baseParams));
        p['school.search'] = query;
        return {label: 'search', url: buildUrl(p)};
      })(),
      // 2. Exact name match
      (function() {
        var p = JSON.parse(JSON.stringify(baseParams));
        p['school.name'] = query;
        return {label: 'exact', url: buildUrl(p)};
      })(),
      // 3. Regex contains
      (function() {
        var p = JSON.parse(JSON.stringify(baseParams));
        p['school.name'] = '~.*' + CollegeTools.Utils.escapeRegex(query) + '.*';
        return {label: 'regex', url: buildUrl(p)};
      })(),
    ];

    var results = [];
    var notes = [];

    for (var a=0; a<attempts.length; a++) {
      var response = fetchJsonWithRetries(attempts[a].url, {useCache: true, executionBudget: options.executionBudget});

      if (response.ok && response.data && response.data.results && response.data.results.length) {
        results = response.data.results;
        var cacheNote = response.fromCache ? ' (cached)' : '';
        notes.push(attempts[a].label + ':200(' + response.data.results.length + ')' + cacheNote);
        break;
      } else {
        notes.push(attempts[a].label + ':' + (response.statusCode || 'err'));
        if (response.error && response.error.includes('time limit')) {
          notes.push('time_limit');
          break; // Don't continue if we're approaching the execution limit
        }
      }
    }

    return {
      ok: results.length > 0,
      results: results,
      notes: notes.join(' | '),
    };
  }

  /**
   * Fetches detailed college data for filling a row
   * @param {string} collegeName - Name of the college to search for
   * @param {Object=} options - Optional shared execution options
   * @returns {Object} Result with college data or error info
   */
  function fetchCollegeData(collegeName, options) {
    options = options || {};
    var apiKey = getApiKey();
    if (!apiKey) {
      return {ok: false, error: 'API key not found'};
    }

    // Check execution time limit before proceeding
    if (!checkExecutionTimeLimit(options)) {
      return {
        ok: false,
        error: 'Execution time limit approaching',
        unverified: true,
      };
    }

    // school.name is an autocomplete filter, so try it first, then regex and
    // fuzzy fallbacks. Later pages are read until an exact name appears.
    // A query with no exact name keeps the first school on the first page.
    var baseParams = {
      'api_key': apiKey,
      'per_page': NAME_MATCH_PAGE_SIZE,
      'fields': CollegeTools.Config.API_FIELDS,
      'school.operating': 1,
    };

    // Exact match attempt
    var q1 = JSON.parse(JSON.stringify(baseParams));
    q1['school.name'] = collegeName;
    var url1 = buildUrl(q1);

    var r1 = fetchJsonWithRetries(url1, {
      useCache: false,
      executionBudget: options.executionBudget,
    }); // Don't cache detailed data
    var results = [];
    var noteBits = [];
    var page = 0;
    var pageData = null;
    // Set when a later page could still hold the exact school but was not read.
    // The first-page school is then a guess, so the row is not written.
    var unverified = '';
    // Set when a fallback request failed, so an empty result is not a real no-match.
    var lookupFailed = false;

    if (r1.ok && r1.data) {
      pageData = r1.data;
      noteBits.push('exact:200');
    } else {
      noteBits.push('exact:' + (r1.statusCode || 'err'));
      // A temporary failure of the first query (a rate limit, a server error, no
      // network, the time limit): the fallbacks would only get the same failure,
      // or pick a substring school, so stop here and leave the row alone. A
      // permanent error (a revoked key, a rejected query) is not retryable and
      // takes the normal path, so its status lands in Notes.
      if (isTemporaryFailure_(r1)) {
        return {
          ok: false,
          unverified: true,
          error: r1.error === 'Execution time limit approaching' ?
            r1.error :
            'could not reach Scorecard for "' + collegeName + '" (' + noteBits.join(' | ') + ')',
        };
      }
    }

    while (pageData && page < NAME_MATCH_MAX_PAGES) {
      var pageResults = pageData.results || [];
      var exact = takeExactNameMatch_(pageResults, collegeName);
      if (exact) {
        results = [exact];
        if (page > 0) noteBits.push('exact:page' + page);
        break;
      }
      if (!results.length) results = pageResults.slice();
      if (!hasAnotherNamePage_(pageData, page, collegeName)) break;
      if (!checkExecutionTimeLimit(options)) {
        unverified = 'Execution time limit approaching';
        break;
      }

      page += 1;
      var nextParams = JSON.parse(JSON.stringify(baseParams));
      nextParams['school.name'] = collegeName;
      nextParams.page = page;
      var next = fetchJsonWithRetries(buildUrl(nextParams), {
        useCache: false,
        executionBudget: options.executionBudget,
      });
      if (!next.ok || !next.data) {
        noteBits.push('exact:page' + page + ':' + (next.statusCode || 'err'));
        unverified = next.error === 'Execution time limit approaching' ?
          next.error :
          'could not read page ' + (page + 1) + ' of "' + collegeName + '" (' + noteBits.join(' | ') + ')';
        break;
      }
      pageData = next.data;
    }

    if (unverified) {
      return {ok: false, error: unverified, unverified: true};
    }

    // Regex fallback if no results and time allows
    if (!results.length && checkExecutionTimeLimit(options)) {
      var q2 = JSON.parse(JSON.stringify(baseParams));
      q2['school.name'] = '~.*' + CollegeTools.Utils.escapeRegex(collegeName) + '.*';
      var url2 = buildUrl(q2);

      var r2 = fetchJsonWithRetries(url2, {useCache: false, executionBudget: options.executionBudget});
      if (r2.ok && r2.data && r2.data.results) {
        results = preferExactNameMatches_(r2.data.results, collegeName);
        noteBits.push('regex:200');
      } else {
        noteBits.push('regex:' + (r2.statusCode || 'err'));
        if (isTemporaryFailure_(r2)) lookupFailed = true;
      }
    }

    // Fuzzy Scorecard search handles common abbreviations and alternate school
    // names that neither the exact nor full-name regex query can find.
    if (!results.length && checkExecutionTimeLimit(options)) {
      var q3 = JSON.parse(JSON.stringify(baseParams));
      q3['school.search'] = collegeName;
      var url3 = buildUrl(q3);

      var r3 = fetchJsonWithRetries(url3, {useCache: false, executionBudget: options.executionBudget});
      if (r3.ok && r3.data && r3.data.results) {
        results = preferExactNameMatches_(r3.data.results, collegeName);
        noteBits.push('search:200');
      } else {
        noteBits.push('search:' + (r3.statusCode || 'err'));
        if (isTemporaryFailure_(r3)) lookupFailed = true;
      }
    }

    if (!results.length) {
      // Out of time before every lookup could run: this may not be a real
      // "no match", so the row must not be blanked as one.
      if (!checkExecutionTimeLimit(options)) {
        return {ok: false, error: 'Execution time limit approaching', unverified: true};
      }
      if (lookupFailed) {
        return {
          ok: false,
          unverified: true,
          error: 'could not finish looking up "' + collegeName + '" (' + noteBits.join(' | ') + ')',
        };
      }
      return {
        ok: false,
        error: 'no match for "' + collegeName + '" (' + noteBits.join(' | ') + ')',
      };
    }

    return {
      ok: true,
      data: results[0],
      notes: noteBits.join(' | '),
    };
  }

  /**
   * Fetches multiple colleges concurrently. Exact-name requests run first.
   * A name whose page has no exact school but could have one on a later page is
   * read page by page in further waves, up to 5 pages. Only empty exact
   * responses receive a regex fallback. Transport failures and unreadable
   * pages use the existing retry-aware single fetch. Names that run out of the
   * time budget come back as {ok: false, unverified: true} so the caller leaves
   * their rows unchanged.
   * @param {string[]} collegeNames - Names in requested result order
   * @param {Object=} options - Optional shared execution options
   * @returns {Array<Object>} One fetchCollegeData-style result per input name
   */
  function fetchCollegeDataBatch(collegeNames, options) {
    options = options || {};
    if (!collegeNames || !collegeNames.length) return [];
    if (typeof UrlFetchApp === 'undefined' || typeof UrlFetchApp.fetchAll !== 'function') {
      return collegeNames.map(function(name) {
        return fetchCollegeData(name, options);
      });
    }

    var apiKey = getApiKey();
    if (!apiKey) {
      return collegeNames.map(function() {
        return {ok: false, error: 'API key not found'};
      });
    }

    var uniqueNames = [];
    var seen = Object.create(null);
    collegeNames.forEach(function(name) {
      if (!seen[name]) {
        seen[name] = true;
        uniqueNames.push(name);
      }
    });

    var baseParams = {
      'api_key': apiKey,
      'per_page': NAME_MATCH_PAGE_SIZE,
      'fields': CollegeTools.Config.API_FIELDS,
      'school.operating': 1,
    };
    var requestOptions = requestOptions_();
    var chunkSize = CollegeTools.Config.API_CONFIG.BATCH_FETCH_SIZE || 20;
    var resultByName = Object.create(null);
    var retryNames = [];
    var fallbackNames = [];
    var fuzzyNames = [];
    var pendingPages = [];

    /**
     * Builds one request per name for an exact or regex query wave.
     * @param {string[]} names - College names
     * @param {boolean} useRegex - Whether to build regex fallback queries
     * @param {number=} page - Zero-based result page
     * @returns {Array<Object>} UrlFetch request objects
     * @private
     */
    function requestsFor_(names, useRegex, page) {
      return names.map(function(name) {
        var params = JSON.parse(JSON.stringify(baseParams));
        if (page) params.page = page;
        params['school.name'] = useRegex ?
          '~.*' + CollegeTools.Utils.escapeRegex(name) + '.*' :
          name;
        return {
          url: buildUrl(params),
          method: requestOptions.method,
          headers: requestOptions.headers,
          muteHttpExceptions: requestOptions.muteHttpExceptions,
        };
      });
    }

    try {
      var exactResponses = fetchAllInChunks_(requestsFor_(uniqueNames, false), chunkSize);
      uniqueNames.forEach(function(name, i) {
        var parsed = parseBatchResponse_(exactResponses[i]);
        if (!parsed.ok) {
          retryNames.push(name);
          return;
        }
        var results = parsed.data && parsed.data.results || [];
        var exact = takeExactNameMatch_(results, name);
        if (exact) {
          resultByName[name] = {ok: true, data: exact, notes: 'exact:200 (batch)'};
        } else if (results.length && hasAnotherNamePage_(parsed.data, 0, name)) {
          pendingPages.push({
            name: name,
            first: results[0],
          });
        } else if (results.length) {
          resultByName[name] = {ok: true, data: results[0], notes: 'exact:200 (batch)'};
        } else {
          fallbackNames.push(name);
        }
      });

      var page = 1;
      while (pendingPages.length && page < NAME_MATCH_MAX_PAGES && checkExecutionTimeLimit(options)) {
        var pageResponses = fetchAllInChunks_(requestsFor_(pendingPages.map(function(item) {
          return item.name;
        }), false, page), chunkSize);
        var stillPending = [];
        pendingPages.forEach(function(item, index) {
          var pageParsed = parseBatchResponse_(pageResponses[index]);
          if (!pageParsed.ok) {
            // Do not guess: the exact school may be on the failed page.
            retryNames.push(item.name);
            return;
          }
          var pageExact = takeExactNameMatch_(pageParsed.data && pageParsed.data.results || [], item.name);
          if (pageExact) {
            resultByName[item.name] = {
              ok: true,
              data: pageExact,
              notes: 'exact:200 page:' + page + ' (batch)',
            };
            return;
          }
          if (hasAnotherNamePage_(pageParsed.data, page, item.name)) {
            stillPending.push(item);
          } else {
            resultByName[item.name] = {ok: true, data: item.first, notes: 'exact:200 (batch)'};
          }
        });
        pendingPages = stillPending;
        page += 1;
      }
      // Names still pending here ran out of budget before every page was read.
      // They are marked unverified rather than taking the first-page school as
      // a guess, so fill leaves their rows unchanged.
      pendingPages.forEach(function(item) {
        if (!resultByName[item.name] && retryNames.indexOf(item.name) === -1) {
          resultByName[item.name] = {ok: false, error: 'Execution time limit approaching', unverified: true};
        }
      });

      if (fallbackNames.length && checkExecutionTimeLimit(options)) {
        var fallbackResponses = fetchAllInChunks_(requestsFor_(fallbackNames, true), chunkSize);
        fallbackNames.forEach(function(name, i) {
          var parsed = parseBatchResponse_(fallbackResponses[i]);
          if (!parsed.ok) {
            retryNames.push(name);
            return;
          }
          var results = preferExactNameMatches_(parsed.data && parsed.data.results || [], name);
          if (results.length) {
            resultByName[name] = {
              ok: true,
              data: results[0],
              notes: 'exact:200(0) | regex:200 (batch)',
            };
          } else {
            fuzzyNames.push(name);
          }
        });
      }

      if (fuzzyNames.length && checkExecutionTimeLimit(options)) {
        var fuzzyRequests = fuzzyNames.map(function(name) {
          var params = JSON.parse(JSON.stringify(baseParams));
          params['school.search'] = name;
          return {
            url: buildUrl(params),
            method: requestOptions.method,
            headers: requestOptions.headers,
            muteHttpExceptions: requestOptions.muteHttpExceptions,
          };
        });
        var fuzzyResponses = fetchAllInChunks_(fuzzyRequests, chunkSize);
        fuzzyNames.forEach(function(name, i) {
          var parsed = parseBatchResponse_(fuzzyResponses[i]);
          if (!parsed.ok) {
            retryNames.push(name);
            return;
          }
          var results = preferExactNameMatches_(parsed.data && parsed.data.results || [], name);
          resultByName[name] = results.length ?
            {ok: true, data: results[0], notes: 'exact:200(0) | regex:200(0) | search:200 (batch)'} :
            {ok: false, error: 'no match for "' + name + '" (exact:200 | regex:200 | search:200)'};
        });
      }
    } catch (error) {
      retryNames = uniqueNames.filter(function(name) {
        return !resultByName[name];
      });
    }

    retryNames.forEach(function(name) {
      resultByName[name] = fetchCollegeData(name, options);
    });

    return collegeNames.map(function(name) {
      return resultByName[name] || {ok: false, error: 'Execution time limit approaching', unverified: true};
    });
  }

  /**
   * Clears tracked API response cache entries.
   * Keys written by setCachedData are registered in ScriptProperties so they
   * can be explicitly removed here.
   */
  function clearCache() {
    try {
      var props = PropertiesService.getScriptProperties();
      var registry = props.getProperty('scorecard_cache_keys');
      var keys = registry ? JSON.parse(registry) : [];
      if (keys.length) {
        var cache = CacheService.getScriptCache();
        cache.removeAll(keys);
        props.deleteProperty('scorecard_cache_keys');
      }
      SpreadsheetApp.getUi().alert('API cache cleared (' + keys.length + ' entr' +
        (keys.length === 1 ? 'y' : 'ies') + ' removed).');
    } catch (e) {
      SpreadsheetApp.getUi().alert('Cache clearing failed: ' + e.toString());
    }
  }

  /**
   * Returns true if the API key sheet exists and contains a plausible key.
   * Does not make a network call; useful for quick setup checks without
   * triggering the full getApiKey() alert flow.
   * @returns {boolean}
   */
  function isApiKeyConfigured() {
    var ss = SpreadsheetApp.getActive();
    var keySheet = ss.getSheetByName(CollegeTools.Config.SHEET_NAMES.API_KEY);
    if (!keySheet) return false;
    var apiKey = (keySheet.getRange('A1').getValue() || '').toString().trim();
    return !!(apiKey &&
      apiKey !== 'your_api_key_here' &&
      apiKey !== 'DEMO_KEY' &&
      !apiKey.includes('your') &&
      !apiKey.includes('<') &&
      apiKey.length >= 10);
  }

  // Public API
  return {
    searchColleges: searchColleges,
    fetchCollegeData: fetchCollegeData,
    fetchCollegeDataBatch: fetchCollegeDataBatch,
    typeFromOwnership: typeFromOwnership,
    clearCache: clearCache,
    isApiKeyConfigured: isApiKeyConfigured,
  };
})();
