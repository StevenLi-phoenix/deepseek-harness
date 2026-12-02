/**
 * The DOM capture of one Brightspace list page, the single copy of the script the courses collector parses: run in
 * the page as `area => {...}`, it reads facts only from the main content region (open shadow roots included) and
 * returns `{ main, auth_required }` when there is no visible main region or a visible password field, otherwise
 * `{ url, main: true, auth_required: false, rows, notices, busy, paginated }` plus `content_index` for `content` and
 * `materials`. It never clicks anything or follows a link it reads.
 */

/** Source of the capture function, `area => {...}`; its value is JSON-serializable. */
export const CAPTURE_SOURCE: string = String.raw`area => {
    function closest(node, selector) {
        for (let current = node; current; current = current.parentElement || current.getRootNode().host) {
            if (current.matches && current.matches(selector)) return current;
        }
        return null;
    }
    function visible(node) {
        if (!node.getClientRects().length || closest(node, '[hidden],[aria-hidden="true"],template,inert,[inert]')) return false;
        for (let current = node; current; current = current.parentElement || current.getRootNode().host) {
            const s = getComputedStyle(current);
            if (s.display === 'none' || s.visibility !== 'visible' || s.opacity === '0') return false;
        }
        return true;
    }
    function all(root, selector) {
        const result = [];
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        for (let e = walker.nextNode(); e; e = walker.nextNode()) {
            if (e.matches(selector)) result.push(e);
            if (e.shadowRoot) result.push(...all(e.shadowRoot, selector));
        }
        return result;
    }
    const auth = all(document, 'input[type="password"]').some(visible);
    const main = all(document, 'main,[role="main"],#d2l_body_main,d2l-page-main').find(visible);
    if (!main || auth) return {main: Boolean(main), auth_required: auth};
    const nav = 'nav,[role="navigation"],footer,[role="contentinfo"],d2l-navigation';
    const inContent = e => visible(e) && !closest(e, nav);
    const text = e => (e.innerText || '').trim();
    const href = a => ({text: text(a), href: a.getAttribute('href') || ''});
    const rowSelector = 'tr,[role="row"],d2l-table-row';
    const cellSelector = 'th,td,[role="cell"],[role="gridcell"],[role="rowheader"],[role="columnheader"],d2l-table-cell';
    const rows = [];
    for (const e of all(main, rowSelector).filter(inContent)) {
        const cells = all(e, cellSelector).filter(c => closest(c, rowSelector) === e && inContent(c));
        if (!cells.length) continue;
        const header = cells.every(c => c.matches('th:not([scope="row"]),[role="columnheader"]'));
        rows.push({text: text(e), cells: cells.map(text), header,
            links: all(e, 'a[href]').filter(a => closest(a, rowSelector) === e && inContent(a)).map(href),
            grade_object_id: e.getAttribute('data-grade-object-id') || '', dom_id: e.id});
    }
    // Discussion topics can be presented in headings/lists rather than tables.
    // Only snapshot title links, not peers' posts or the surrounding navigation shell.
    const extraLink = area === 'discussions' ? /\/discussions\/topics\/[0-9]+\/view\/?(?:[?#]|$)/i : null;
    if (extraLink) {
        const bodySelector = '.d2l-html-block-rendered';
        for (const link of all(main, 'a[href]').filter(a => inContent(a) && !closest(a, rowSelector) && !closest(a, bodySelector))) {
            if (!extraLink.test(link.getAttribute('href') || '')) continue;
            rows.push({text: text(link), cells: [], links: [href(link)], header: false});
        }
    }
    const notices = all(main, 'p,span,div,[role="status"],d2l-empty-state')
        .filter(e => inContent(e) && !closest(e, rowSelector) && e.children.length <= 1)
        .map(text).filter(t => t.length > 0 && t.length <= 120);
    const busy = main.matches('[aria-busy="true"]') ||
        all(main, '[aria-busy="true"],[role="progressbar"],d2l-loading-spinner').some(inContent) ||
        notices.some(t => /^loading(?:[. …]+)?$/i.test(t));
    const paginated = all(main, 'a,button,[role="button"],select,d2l-button,d2l-paging,d2l-pagination').some(n => {
        if (!visible(n) || closest(n, '[disabled],[aria-disabled="true"]')) return false;
        const name = (n.getAttribute('aria-label') || n.getAttribute('title') || text(n)).trim();
        if (n.getAttribute('rel') === 'next') return true;
        if (n.matches('select') && /page/i.test(name) && !/per page|page size/i.test(name) && n.options.length > 1) return true;
        return n.matches('d2l-paging,d2l-pagination') || /^(?:go to |show )?(?:next|previous)(?: page)?$/i.test(name) ||
            /^(?:load|show|view) more(?: items| results)?$/i.test(name);
    });
    const result = {url: location.href, main: true, auth_required: false, rows, notices, busy, paginated};
    if (area === 'content' || area === 'materials') {
        result.content_index = all(main, '[role="tree"],a[href]').some(e => inContent(e) &&
            (e.matches('[role="tree"]') || /\/d2l\/le\/content\/[0-9]+\/viewContent\/[0-9]+\/View/i.test(e.getAttribute('href') || '')));
    }
    return result;
}`

/**
 * The expression that runs the capture for one area.
 * @param area - the list page's area, passed to the capture as its argument.
 * @returns an expression whose value is the capture object.
 */
export function captureExpression(area: string): string {
  return `(${CAPTURE_SOURCE})(${JSON.stringify(area)})`
}
