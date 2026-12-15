/*
 * Pages for find-in-page coverage: matches above and below the
 * fold, a case difference, a match split across inline elements,
 * text that must not match (hidden, form-field values, script
 * text, a closed shadow tree), text that must (an open shadow
 * tree, slotted light DOM, a nested frame), and a button that
 * adds a match after the search has run.
 *
 * The word "needle" matches, in document order: one, two (the
 * capitalised one), three (split across a <b>), inner (the
 * nested frame), shadow (the open tree), slotted (the light DOM
 * assigned into the open tree). The dynamic button adds a
 * seventh at the end.
 */
import { page, send } from '../http-helpers.mjs';

export function handleFind(res) {
  send(
    res,
    200,
    page(
      'Find fixture',
      '<h1>Find fixture</h1>' +
        '<p id="m1">needle one</p>' +
        '<p id="alpha">alpha marker</p>' +
        '<div style="height:1200px"></div>' +
        '<p id="m2">Needle two</p>' +
        '<div style="height:1200px"></div>' +
        '<p id="m3">nee<b>dle</b> three</p>' +
        '<p style="display:none">needle hidden display</p>' +
        '<p style="visibility:hidden">needle hidden visibility</p>' +
        '<input id="field" value="needle in a field">' +
        '<textarea id="area">needle in a textarea</textarea>' +
        '<iframe id="inner" src="/find-inner" title="inner" ' +
        'style="width:400px;height:200px"></iframe>' +
        '<div id="open-host"><span>needle slotted</span></div>' +
        '<div id="closed-host"></div>' +
        '<button id="add" type="button">Add a match</button>' +
        '<div id="added"></div>' +
        '<script>' +
        'var needle = "needle in a script";' +
        'var open = document.getElementById("open-host")' +
        '.attachShadow({ mode: "open" });' +
        'open.innerHTML = "<p>needle shadow</p><slot></slot>";' +
        'var closed = document.getElementById("closed-host")' +
        '.attachShadow({ mode: "closed" });' +
        'closed.innerHTML = "<p>needle closed</p>";' +
        'document.getElementById("add").addEventListener("click", function () {' +
        '  var p = document.createElement("p");' +
        '  p.textContent = "needle dynamic";' +
        '  document.getElementById("added").appendChild(p);' +
        '});' +
        '</script>'
    )
  );
}

export function handleFindInner(res) {
  send(res, 200, page('Find inner', '<p id="inner-match">needle inner</p>'));
}
