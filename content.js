(() => {
  const hostname = window.location.hostname;
  const isAmazon = hostname.includes('amazon.');
  const isFacebook = hostname.includes('facebook.com');
  const isReddit = hostname.includes('reddit.com');
  const isGmail = hostname === 'mail.google.com';
  const isOutlook =
    hostname === 'outlook.live.com' ||
    hostname === 'outlook.office.com' ||
    hostname === 'outlook.office365.com' ||
    hostname === 'outlook.cloud.microsoft';

  const REVIEW_SORT_VALUE = 'review-rank';

  // ============================================================================
  // AMAZON LOGIC
  // ============================================================================

  // 1. If we land on an Amazon search page (/s) without an explicit sort parameter (`s=`),
  // redirect immediately to sort by Avg. Customer Review.
  function enforceDefaultSortInUrl() {
    if (!isAmazon) return false;
    const url = new URL(window.location.href);
    const isSearchPage = url.pathname === '/s' || url.pathname.startsWith('/s/');
    const hasQuery = url.searchParams.has('k') || url.searchParams.has('field-keywords');

    if (isSearchPage && hasQuery && !url.searchParams.has('s')) {
      url.searchParams.set('s', REVIEW_SORT_VALUE);
      window.location.replace(url.toString());
      return true;
    }
    return false;
  }

  if (enforceDefaultSortInUrl()) {
    return;
  }

  // 2. Inject hidden sort input into Amazon's search bar so new searches
  // request Avg. Customer Review on the first load (avoiding a redirect).
  function injectSearchFormSort() {
    const form = document.getElementById('nav-search-bar-form');
    if (!form) return;

    let sortInput = form.querySelector('input[name="s"]');
    if (!sortInput) {
      sortInput = document.createElement('input');
      sortInput.type = 'hidden';
      sortInput.name = 's';
      form.appendChild(sortInput);
    }
    sortInput.value = REVIEW_SORT_VALUE;
  }

  // 3. Remove Amazon sponsored products, brand banners, ad carousels, and excluded keywords.
  function removeAmazonSponsoredResults() {
    const directSelectors = [
      '.AdHolder',
      '[data-component-type="sp-sponsored-result"]',
      '[data-component-type="s-ads-metrics"]',
      '.puis-sponsored-label-text',
      '.s-sponsored-label-info-icon',
      '[data-cel-widget*="AdHolder"]',
      '[cel_widget_id*="multi-brand-creative"]',
      'div[id^="sp_detail"]',
      'div[id^="ape_"]'
    ];

    document.querySelectorAll(directSelectors.join(',')).forEach((el) => {
      const card =
        el.closest('[data-component-type="s-search-result"]') ||
        el.closest('.s-result-item') ||
        el.closest('.s-widget-container') ||
        el;
      card.remove();
    });

    const excludedKeywordRegex = /christian/i;

    document.querySelectorAll('[data-component-type="s-search-result"], .s-result-item').forEach((card) => {
      if (excludedKeywordRegex.test(card.textContent || '')) {
        card.remove();
        return;
      }

      const spans = card.querySelectorAll('span, a[aria-label*="Sponsored"]');
      for (const el of spans) {
        const text = el.textContent ? el.textContent.trim() : '';
        const aria = el.getAttribute('aria-label') || '';
        if (text === 'Sponsored' || aria.includes('Sponsored')) {
          card.remove();
          break;
        }
      }
    });
  }

  // ============================================================================
  // FACEBOOK MARKETPLACE LOGIC
  // ============================================================================

  function isAdLabelText(rawText) {
    if (!rawText) return false;
    const text = rawText.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    return (
      text === 'Ad' ||
      text === 'Sponsored' ||
      /^Ad\s*[·•\-]/i.test(text) ||
      /^Sponsored\s*[·•\-]/i.test(text)
    );
  }

  // Extract visible text from a small badge element while ignoring hidden anti-adblock decoy spans
  function getCleanBadgeText(el) {
    if (!el) return '';
    if (el.children.length === 0) {
      return (el.textContent || '').trim();
    }
    let result = '';
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent) continue;
      const style = window.getComputedStyle(parent);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.opacity === '0' ||
        style.fontSize === '0px' ||
        style.width === '0px' ||
        style.height === '0px' ||
        (style.position === 'absolute' && parseFloat(style.left) < -100)
      ) {
        continue;
      }
      result += node.nodeValue;
    }
    return result.trim();
  }

  function isForbiddenContainer(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return true;
    const role = node.getAttribute('role');
    if (role === 'main' || role === 'dialog' || role === 'navigation' || role === 'banner') {
      return true;
    }
    if (node.querySelector('[role="main"], [role="dialog"]')) {
      return true;
    }
    // A single Marketplace grid card is a single column tile (never wider than ~520px)
    const width = node.offsetWidth;
    if (width > 520) {
      return true;
    }
    return false;
  }

  function isCardSizedTile(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
    const w = node.offsetWidth;
    const h = node.offsetHeight;
    return w >= 120 && w <= 520 && h >= 140;
  }

  function hasCardMedia(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
    return Boolean(node.querySelector('img, video'));
  }

  function countOrganicMarketplaceIds(node) {
    const organicLinks = node.querySelectorAll('a[href*="/marketplace/item/"]');
    const uniqueItemIds = new Set();
    organicLinks.forEach((a) => {
      const match = a.getAttribute('href')?.match(/\/marketplace\/item\/(\d+)/);
      if (match) uniqueItemIds.add(match[1]);
    });
    return uniqueItemIds.size;
  }

  // Walk up from any inner element (badge, video, link) to the outer grid cell of that single card
  function findMarketplaceGridTile(startEl) {
    let curr = startEl;
    let depth = 0;
    const MAX_DEPTH = 25;

    while (curr && curr !== document.body && curr !== document.documentElement && depth < MAX_DEPTH) {
      const parent = curr.parentElement;
      if (!parent) break;

      if (isForbiddenContainer(curr)) {
        return null;
      }

      if (hasCardMedia(curr) && isCardSizedTile(curr)) {
        const parentWidth = parent.offsetWidth;
        // When `parent` is the multi-column row/grid container, it is significantly wider than a single tile
        const isMultiColumnParent = parentWidth > curr.offsetWidth * 1.7;

        let siblingHasMedia = false;
        for (const child of parent.children) {
          if (child !== curr && hasCardMedia(child)) {
            siblingHasMedia = true;
            break;
          }
        }

        if (isMultiColumnParent && siblingHasMedia) {
          if (countOrganicMarketplaceIds(curr) <= 1) {
            return curr;
          }
          return null;
        }
      }

      curr = parent;
      depth++;
    }

    return null;
  }

  function tileHasAdBadge(tile) {
    // Fast check on innerText lines
    const lines = (tile.innerText || '').split('\n');
    for (const line of lines) {
      if (isAdLabelText(line)) return true;
    }

    // Check aria-labels and obfuscated small text containers inside the tile
    const els = tile.querySelectorAll('span, div[aria-label], a[aria-label]');
    for (const el of els) {
      const aria = el.getAttribute('aria-label') || '';
      if (isAdLabelText(aria)) return true;

      if (el.children.length <= 15 && (el.textContent || '').length <= 45) {
        if (isAdLabelText(getCleanBadgeText(el))) {
          return true;
        }
      }
    }
    return false;
  }

  function hideFacebookMarketplaceAds() {
    const pathname = window.location.pathname;
    // Only run on Marketplace browse/search pages, never inside an individual item detail view
    if (!pathname.startsWith('/marketplace') || pathname.startsWith('/marketplace/item')) {
      return;
    }

    // 1. Locate all active Marketplace grid containers via organic `/marketplace/item/` links
    // and inspect every sibling tile in those grids.
    const gridContainers = new Set();
    document.querySelectorAll('a[href*="/marketplace/item/"]').forEach((link) => {
      if (link.closest('[role="dialog"]')) return;
      const tile = findMarketplaceGridTile(link);
      if (tile && tile.parentElement) {
        gridContainers.add(tile.parentElement);
      }
    });

    gridContainers.forEach((grid) => {
      for (const tile of grid.children) {
        if (tile.getAttribute('data-antimazon-hidden') === 'true') continue;
        if (isForbiddenContainer(tile) || !hasCardMedia(tile) || !isCardSizedTile(tile)) continue;

        const hasOrganicItemLink = Boolean(tile.querySelector('a[href*="/marketplace/item/"]'));
        const hasVideo = Boolean(tile.querySelector('video'));
        const hasText = (tile.innerText || '').trim().length > 0;

        // Every real Marketplace item tile links to `/marketplace/item/<id>`.
        // Injected third-party ad tiles (e.g. video ads or brand ads) sit in the same grid
        // without a `/marketplace/item/` link, or contain a `<video>` player, or carry an "Ad" label.
        if ((!hasOrganicItemLink && hasText) || hasVideo || tileHasAdBadge(tile)) {
          tile.setAttribute('data-antimazon-hidden', 'true');
        }
      }
    });

    // 2. Fallback: directly find any `<video>` or "Ad"/"Sponsored" badge in Marketplace grids
    document.querySelectorAll('video').forEach((video) => {
      if (video.closest('[data-antimazon-hidden="true"], [role="dialog"]')) return;
      const tile = findMarketplaceGridTile(video);
      if (tile) {
        tile.setAttribute('data-antimazon-hidden', 'true');
      }
    });

    const candidates = document.querySelectorAll(
      'span, div[aria-label="Ad"], div[aria-label="Sponsored"], a[aria-label="Ad"], a[aria-label="Sponsored"]'
    );

    for (const el of candidates) {
      if (el.closest('[data-antimazon-hidden="true"], [role="dialog"]')) continue;

      const aria = el.getAttribute('aria-label') || '';
      let isAd = isAdLabelText(aria);

      if (!isAd) {
        const raw = el.textContent || '';
        if (raw.length > 0 && raw.length <= 45 && el.children.length <= 15) {
          if (el.children.length === 0 && isAdLabelText(raw)) {
            isAd = true;
          } else if (isAdLabelText(getCleanBadgeText(el))) {
            isAd = true;
          }
        }
      }

      if (isAd) {
        const tile = findMarketplaceGridTile(el);
        if (tile) {
          tile.setAttribute('data-antimazon-hidden', 'true');
        }
      }
    }
  }

  // ============================================================================
  // REDDIT LOGIC
  // ============================================================================

  function hideRedditAds() {
    const adSelectors = [
      'shreddit-ad-post',
      'shreddit-comments-page-ad',
      'shreddit-sidebar-ad',
      'shreddit-dynamic-ad-link',
      'shreddit-post[promoted]',
      '.promotedlink',
      '.promoted',
      '#siteTable_promoted',
      'div[data-before-content="advertisement"]',
      '[data-testid="ad-post"]'
    ];

    document.querySelectorAll(adSelectors.join(',')).forEach((el) => {
      const container = el.closest('article') || el;
      container.setAttribute('data-antimazon-hidden', 'true');
    });

    // Catch fallback posts/cards containing a "Promoted" badge
    document.querySelectorAll('article, shreddit-post, [data-testid="post-container"]').forEach((post) => {
      if (post.getAttribute('data-antimazon-hidden') === 'true') return;

      const spans = post.querySelectorAll('span, div');
      for (const el of spans) {
        if (el.children.length === 0) {
          const text = (el.textContent || '').trim();
          if (text === 'Promoted' || text === 'Sponsored') {
            const container = post.closest('article') || post;
            container.setAttribute('data-antimazon-hidden', 'true');
            break;
          }
        }
      }
    });
  }

  // ============================================================================
  // GMAIL LOGIC
  // ============================================================================

  const GMAIL_IGNORED_ANCESTOR = [
    '[data-antimazon-hidden="true"]',
    '[role="navigation"]',
    '[role="banner"]',
    '[role="dialog"]',
    '[role="menu"]',
    '[role="listbox"]',
    '[role="search"]',
    '[role="tablist"]',
    '[role="tab"]',
    '[data-message-id]',
    '[data-legacy-message-id]',
    '.a3s'
  ].join(',');

  const GMAIL_SHELL_SELECTOR = [
    '[role="main"]',
    '[role="navigation"]',
    '[role="banner"]',
    '[role="tabpanel"]',
    '[role="tablist"]',
    '[role="tab"]',
    '[role="dialog"]',
    '[role="search"]',
    '[data-message-id]',
    '[data-legacy-message-id]',
    '.a3s',
    'form'
  ].join(',');

  const GMAIL_THREAD_ID_SELECTOR = '[data-legacy-thread-id]:not([data-legacy-thread-id=""]), [data-thread-id^="#thread-"]';

  const GMAIL_AD_CONTROL_SELECTOR = [
    '[aria-label*="Why this ad" i]',
    '[aria-label*="About this ad" i]',
    '[aria-label*="Info about this ad" i]',
    '[aria-label*="Dismiss this ad" i]',
    '[aria-label*="Delete this ad" i]',
    '[aria-label*="Remove this ad" i]',
    '[aria-label*="Save this ad" i]',
    '[aria-label*="Like this ad" i]',
    '[aria-label*="My Ad Center" i]',
    '[data-tooltip*="Why this ad" i]',
    '[data-tooltip*="About this ad" i]',
    '[data-tooltip*="Info about this ad" i]',
    '[data-tooltip*="Dismiss this ad" i]',
    '[data-tooltip*="Delete this ad" i]',
    '[data-tooltip*="Remove this ad" i]',
    '[data-tooltip*="My Ad Center" i]',
    'a[href*="googleadservices.com/pagead/aclk"]',
    'a[href*="adssettings.google.com"]',
    'a[href*="myadcenter.google.com"]'
  ].join(',');

  // Real Gmail email rows have a visible row-selection checkbox on the left;
  // ad rows either omit it or keep a hidden placeholder (while still having a star/save icon).
  function hasVisibleGmailSelectCheckbox(node) {
    const checkboxes = node.querySelectorAll('[role="checkbox"]');
    for (const cb of checkboxes) {
      const aria = (cb.getAttribute('aria-label') || '').toLowerCase();
      if (aria.includes('star') || aria.includes('save') || aria.includes('ad')) {
        continue;
      }
      const style = window.getComputedStyle(cb);
      if (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        style.opacity !== '0' &&
        cb.offsetWidth > 0 &&
        cb.offsetHeight > 0
      ) {
        return true;
      }
    }
    return false;
  }

  function isRealGmailEmailRow(node) {
    return hasVisibleGmailSelectCheckbox(node) || Boolean(node.querySelector(GMAIL_THREAD_ID_SELECTOR));
  }

  function isSafeGmailAdRow(row) {
    if (!row || row.nodeType !== Node.ELEMENT_NODE) return false;
    if (row === document.body || row === document.documentElement) return false;
    if (row.matches(GMAIL_SHELL_SELECTOR) || row.querySelector(GMAIL_SHELL_SELECTOR)) return false;
    if (row.offsetHeight > 320) return false;
    // Never hide a real email row (visible selection checkbox or real thread ID)
    if (isRealGmailEmailRow(row)) return false;
    return true;
  }

  function isSafeGmailAdContainer(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
    if (node === document.body || node === document.documentElement) return false;
    if (node.matches(GMAIL_SHELL_SELECTOR) || node.querySelector(GMAIL_SHELL_SELECTOR)) return false;
    if (isRealGmailEmailRow(node)) return false;
    if (node.offsetHeight > 320) return false;
    return true;
  }

  function findGmailAdTarget(el) {
    // Walk up through all ancestor rows so if an ad row contains a nested <table><tr>
    // around the "Sponsored" snippet, we hide the OUTERMOST full ad row (including star, sender, and icons).
    let bestRow = null;
    let curr = el;
    while (curr && curr !== document.body && curr !== document.documentElement) {
      if (curr.matches('tr, [role="row"]')) {
        if (isRealGmailEmailRow(curr)) {
          // Inside a real email row — never hide any part of it
          return null;
        }
        if (isSafeGmailAdRow(curr)) {
          bestRow = curr;
        } else {
          break;
        }
      }
      curr = curr.parentElement;
    }

    if (bestRow) {
      return bestRow;
    }

    // Fallback for non-table sponsored link cards (e.g. search results or Promotions carousels)
    curr = el.parentElement;
    let best = null;
    let depth = 0;
    const MAX_DEPTH = 20;

    while (curr && curr !== document.body && curr !== document.documentElement && depth < MAX_DEPTH) {
      if (!isSafeGmailAdContainer(curr)) {
        break;
      }
      best = curr;
      curr = curr.parentElement;
      depth++;
    }

    return best;
  }

  function hideGmailAdTarget(target) {
    if (!target || target.getAttribute('data-antimazon-hidden') === 'true') return;
    target.setAttribute('data-antimazon-hidden', 'true');

    // If every row in a standalone ad table is now hidden, collapse the table/wrapper too
    const table = target.closest('table');
    if (table && isSafeGmailAdContainer(table)) {
      const visibleRow = table.querySelector('tr:not([data-antimazon-hidden="true"])');
      if (!visibleRow) {
        table.setAttribute('data-antimazon-hidden', 'true');
        const adBlock = table.closest('.aKB');
        if (adBlock && isSafeGmailAdContainer(adBlock)) {
          adBlock.setAttribute('data-antimazon-hidden', 'true');
        }
      }
    }
  }

  function hideGmailAds() {
    // Gmail keeps multiple [role="main"] containers in the DOM across SPA navigations
    // (e.g. cached email view + inbox/Promotions view), so scan every currently visible one.
    const visibleMains = Array.from(document.querySelectorAll('[role="main"]')).filter(
      (el) => el.offsetWidth > 0 && el.offsetHeight > 0
    );
    const roots = visibleMains.length > 0 ? visibleMains : (document.body ? [document.body] : []);

    for (const main of roots) {
      // 1. Hide rows or cards containing explicit Gmail ad controls or Google ad click URLs
      main.querySelectorAll(GMAIL_AD_CONTROL_SELECTOR).forEach((el) => {
        if (el.closest(GMAIL_IGNORED_ANCESTOR)) return;
        const target = findGmailAdTarget(el);
        if (target) {
          hideGmailAdTarget(target);
        }
      });

      // 2. Hide non-email rows or sponsored link cards labeled "Ad" or "Sponsored"
      main.querySelectorAll('span, div[aria-label="Ad"], div[aria-label="Sponsored"]').forEach((el) => {
        if (el.closest(GMAIL_IGNORED_ANCESTOR)) return;

        const aria = el.getAttribute('aria-label') || '';
        let isAd = isAdLabelText(aria);

        if (!isAd && el.children.length === 0) {
          const text = (el.textContent || '').trim();
          if (text === 'Ad' || text === 'Sponsored') {
            isAd = true;
          }
        }

        if (!isAd) {
          const beforeContent = window.getComputedStyle(el, '::before').content;
          if (beforeContent && beforeContent !== 'none' && beforeContent !== 'normal') {
            const cleaned = beforeContent.replace(/^["']|["']$/g, '').trim();
            if (cleaned === 'Ad' || cleaned === 'Sponsored') {
              isAd = true;
            }
          }
        }

        if (!isAd) return;

        const target = findGmailAdTarget(el);
        if (!target) return;

        const isRow = target.matches('tr, [role="row"]');
        const hasInteractiveLink = Boolean(target.querySelector('a[href], [role="link"], [role="button"]'));
        if (isRow || hasInteractiveLink) {
          hideGmailAdTarget(target);
        }
      });

      // 3. Catch Promotions/Social/Inbox ad rows (whether in the main email table or a separate
      // ad-only table like .aKB) that are styled as listing rows without a visible checkbox or thread ID
      main.querySelectorAll('tr.zA, .aKB tr').forEach((row) => {
        if (row.closest(GMAIL_IGNORED_ANCESTOR)) return;
        if (row.offsetWidth === 0 || row.offsetHeight === 0) return;
        if (!isSafeGmailAdRow(row)) return;

        const target = findGmailAdTarget(row) || row;
        if (isSafeGmailAdRow(target)) {
          hideGmailAdTarget(target);
        }
      });

      main.querySelectorAll('table').forEach((table) => {
        if (table.closest(GMAIL_IGNORED_ANCESTOR)) return;
        if (table.offsetWidth === 0 || table.offsetHeight === 0) return;
        if (!hasVisibleGmailSelectCheckbox(table)) return;

        table.querySelectorAll('tr').forEach((row) => {
          if (row.closest(GMAIL_IGNORED_ANCESTOR)) return;
          if (!isSafeGmailAdRow(row)) return;

          const looksLikeListingRow =
            row.classList.contains('zA') ||
            Boolean(row.querySelector('[aria-label*="star" i], [aria-label*="More" i], [aria-label*="options" i], [data-tooltip]'));

          if (looksLikeListingRow) {
            const target = findGmailAdTarget(row) || row;
            if (isSafeGmailAdRow(target)) {
              hideGmailAdTarget(target);
            }
          }
        });
      });
    }
  }

  // ============================================================================
  // OUTLOOK / HOTMAIL LOGIC
  // ============================================================================

  const OUTLOOK_IGNORED_ANCESTOR = [
    '[data-antimazon-hidden="true"]',
    '[role="navigation"]',
    '[role="banner"]',
    '[role="dialog"]',
    '[role="menu"]',
    '[role="menubar"]',
    '[role="search"]',
    '[role="toolbar"]',
    '[role="document"]',
    '[aria-label="Message body" i]',
    '[data-app-section="ReadingPane"]',
    '[data-app-section="NavigationPane"]',
    '[data-convid]:not([data-convid=""])'
  ].join(',');

  const OUTLOOK_SHELL_SELECTOR = [
    '[role="main"]',
    '[role="navigation"]',
    '[role="banner"]',
    '[role="listbox"]',
    '[role="grid"]',
    '[role="treegrid"]',
    '[role="region"]',
    '[role="tablist"]',
    '[role="tab"]',
    '[role="toolbar"]',
    '[role="menubar"]',
    '[role="dialog"]',
    '[role="search"]',
    '[role="document"]',
    '[aria-label="Message body" i]',
    '[aria-label="Reading Pane" i]',
    '[aria-label*="Message list" i]',
    '[aria-label*="Mail list" i]',
    '[data-app-section="ReadingPane"]',
    '[data-app-section="MessageList"]',
    '[data-app-section="MailList"]',
    '[data-app-section="NavigationPane"]',
    '[data-convid]:not([data-convid=""])',
    'form'
  ].join(',');

  const OUTLOOK_AD_MARKER_SELECTOR = [
    '[aria-label="Ad"]',
    '[aria-label="Sponsored"]',
    '[aria-label*="Advertisement" i]',
    '[aria-label*="Why this ad" i]',
    '[aria-label*="About this ad" i]',
    '[aria-label*="Feedback on this ad" i]',
    '[aria-label*="Ad choices" i]',
    '[title="Ad"]',
    '[title*="Advertisement" i]',
    '[data-app-section*="Ad" i]',
    'a[href*="ad-free" i]',
    'iframe[src*="adnxs.com"]',
    'iframe[src*="doubleclick.net"]',
    'iframe[src*="googlesyndication.com"]',
    'iframe[src*="ads.microsoft.com"]',
    'iframe[title*="Advertisement" i]'
  ].join(',');

  function isScrollableContainer(node) {
    const style = window.getComputedStyle(node);
    return style.overflowY === 'auto' || style.overflowY === 'scroll';
  }

  function isInOutlookRightRail(node) {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.width <= 380 && rect.left > window.innerWidth * 0.65;
  }

  function isSafeOutlookAdContainer(node, allowRightRail) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
    if (node === document.body || node === document.documentElement) return false;
    if (node.matches(OUTLOOK_SHELL_SELECTOR) || node.querySelector(OUTLOOK_SHELL_SELECTOR)) return false;

    const w = node.offsetWidth;
    const h = node.offsetHeight;
    if (w === 0 || h === 0) return false;

    // Never hide a tall right-rail container unless it is actually positioned on the far-right rail
    if (allowRightRail && isInOutlookRightRail(node)) {
      return true;
    }

    // For inbox ad rows, never hide a scrollable container or anything taller than a single ad row
    if (isScrollableContainer(node)) return false;
    return h <= 180;
  }

  function findOutlookAdTarget(el) {
    const allowRightRail = isInOutlookRightRail(el);

    // If inside an explicit list item wrapper ([role="option"] / [role="row"]), stop there
    const item = el.closest('[role="option"], [role="row"]');
    if (item && !allowRightRail) {
      return isSafeOutlookAdContainer(item, false) ? item : null;
    }

    let curr = el;
    let best = null;
    let depth = 0;
    const MAX_DEPTH = 20;

    while (curr && curr !== document.body && curr !== document.documentElement && depth < MAX_DEPTH) {
      if (curr !== el && !isSafeOutlookAdContainer(curr, allowRightRail)) {
        break;
      }
      if (isSafeOutlookAdContainer(curr, allowRightRail)) {
        best = curr;
      }
      curr = curr.parentElement;
      depth++;
    }

    return best;
  }

  function hideOutlookAds() {
    // 1. Hide explicit Outlook ad containers, ad iframes, and ad-labeled elements
    document.querySelectorAll(OUTLOOK_AD_MARKER_SELECTOR).forEach((el) => {
      if (el.closest(OUTLOOK_IGNORED_ANCESTOR)) return;
      const target = findOutlookAdTarget(el);
      if (target) {
        target.setAttribute('data-antimazon-hidden', 'true');
      }
    });

    // 2. Hide inbox "Ad" / "Sponsored" rows and right-rail ad-blocker nag panels
    document.querySelectorAll('span, div, i, a').forEach((el) => {
      if (el.closest(OUTLOOK_IGNORED_ANCESTOR)) return;
      if (el.children.length > 0) return;

      const text = (el.textContent || '').trim();
      if (!text || text.length > 120) return;

      const isAdBadge = text === 'Ad' || text === 'Sponsored';
      const isAdBlockerNag =
        /using an ad blocker/i.test(text) ||
        /^Ad-Free Outlook$/i.test(text);

      if (!isAdBadge && !isAdBlockerNag) return;

      const target = findOutlookAdTarget(el);
      if (target) {
        target.setAttribute('data-antimazon-hidden', 'true');
      }
    });
  }

  // ============================================================================
  // INITIALIZATION & OBSERVER
  // ============================================================================

  let scheduled = false;
  function runCleanup() {
    scheduled = false;
    if (isAmazon) {
      injectSearchFormSort();
      removeAmazonSponsoredResults();
    } else if (isFacebook) {
      hideFacebookMarketplaceAds();
    } else if (isReddit) {
      hideRedditAds();
    } else if (isGmail) {
      hideGmailAds();
    } else if (isOutlook) {
      hideOutlookAds();
    }
  }

  function scheduleCleanup() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(runCleanup);
  }

  let spaFollowupTimers = [];
  function scheduleSpaNavCleanup() {
    scheduleCleanup();
    spaFollowupTimers.forEach((id) => clearTimeout(id));
    spaFollowupTimers = [
      setTimeout(scheduleCleanup, 150),
      setTimeout(scheduleCleanup, 500),
      setTimeout(scheduleCleanup, 1000)
    ];
  }

  function init() {
    runCleanup();

    const observer = new MutationObserver(scheduleCleanup);
    if (isGmail || isOutlook) {
      // Gmail and Outlook toggle visibility of cached views via style/aria attributes on navigation
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'aria-hidden', 'aria-selected']
      });
      window.addEventListener('hashchange', scheduleSpaNavCleanup);
      window.addEventListener('popstate', scheduleSpaNavCleanup);
      document.addEventListener('click', scheduleSpaNavCleanup, true);
    } else {
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
