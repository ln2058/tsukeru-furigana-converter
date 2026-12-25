// The page dock sends selected text only as the server accepts it: Japanese,
// whitespace collapsed, at most 120 characters counted as the server counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const { readFileSync } = process.getBuiltinModule('fs');

function loadDock(browserName) {
  const source = readFileSync(new URL(`../${browserName}/js/content-dock.js`, import.meta.url), 'utf8');
  const sandbox = {};
  vm.runInNewContext(`${source}\nObject.assign(globalThis, { pageDockTextStatus, pageDockPillFits, pageDockCleanPlace, pageDockSiteKey, pageDockHiddenSites, pageDockLevels, PAGE_DOCK_LEVELS });`, sandbox);
  return sandbox;
}

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} dock text is collapsed, Japanese, and capped at 120 characters`, () => {
    const { pageDockTextStatus: status } = loadDock(browserName);
    assert.deepEqual({ ...status('  今日は\n\tいい　天気。 ') }, { text: '今日は いい 天気。', status: 'ok', count: 10 });
    assert.equal(status('').status, 'empty');
    assert.equal(status(' \n ').status, 'empty');
    assert.equal(status('Hello there').status, 'not_japanese');
    assert.equal(status('あ'.repeat(120)).status, 'ok');
    assert.deepEqual({ ...status('あ'.repeat(121)) }, { text: 'あ'.repeat(121), status: 'too_long', count: 121 });
    // Characters outside the BMP count once, as Python's len() counts them.
    assert.equal(status(`${'𠮟'.repeat(60)}${'あ'.repeat(60)}`).status, 'ok');
    // Decomposed kana is sent composed (NFC), as the server reads it.
    assert.equal(status('が').text, 'が');
  });
  test(`${browserName} dock pill shows for Japanese text it can read`, () => {
    const { pageDockTextStatus: status, pageDockPillFits: fits } = loadDock(browserName);
    assert.equal(fits(status('天気')), true);
    assert.equal(fits(status('天')), false, 'one character is the dictionary\'s');
    assert.equal(fits(status('Hello there')), false);
    assert.equal(fits(status('')), false);
    assert.equal(fits(status('あ'.repeat(900))), true, 'a long passage can be copied');
    assert.equal(fits({ text: '', status: 'too_long', count: 0 }), false, 'refused unread');
  });

  test(`${browserName} dock place and hidden sites survive bad stored values`, () => {
    const { pageDockCleanPlace: place, pageDockHiddenSites: hidden, pageDockSiteKey: site } = loadDock(browserName);
    for (const bad of [null, undefined, 'left', {}, { side: 'top', y: 'x' }]) assert.deepEqual({ ...place(bad) }, { side: 'right', y: 0.88 });
    assert.deepEqual({ ...place({ side: 'left', y: 0.3 }) }, { side: 'left', y: 0.3 });
    assert.equal(place({ side: 'left', y: 9 }).y, 0.95);
    assert.equal(place({ side: 'left', y: -1 }).y, 0.05);
    assert.deepEqual([...hidden('example.com')], []);
    assert.deepEqual([...hidden(['example.com', 3, ''])], ['example.com']);
    assert.equal(site({ protocol: 'https:', hostname: 'WWW.Example.com' }), 'example.com');
    assert.equal(site({ protocol: 'file:', hostname: '' }), '');
  });

  test(`${browserName} dock controls act on trusted clicks, and its site comes from the tab`, () => {
    const read = (file) => readFileSync(new URL(`../${browserName}/${file}`, import.meta.url), 'utf8');
    const dock = read('js/content-dock.js');
    assert.match(dock, /const press = .*if \(event\.isTrusted\) action\(event\)/);
    assert.equal(dock.match(/addEventListener\('click'/g).length, 2, 'only `press` and the propagation guard listen for clicks');
    const background = read('background.js');
    const handler = background.slice(background.indexOf("message?.action === 'pageDockSite'"));
    assert.match(handler, /^[^}]*?if \(sender\.id !== chrome\.runtime\.id \|\| !sender\.tab \|\| sender\.frameId !== 0\) return false;\s+pageDockSite\(sender\.tab\.url \|\| '', message\.listed\)/);
    assert.match(background, /if \(site && typeof listed === 'boolean'\) await setAutoSite\(site, listed\)/);
  });
  test(`${browserName} dock stays once shown, and Study mode also shows hidden furigana`, async () => {
    const source = readFileSync(new URL(`../${browserName}/js/content-dock.js`, import.meta.url), 'utf8');
    const saved = [];
    const sent = [];
    const sandbox = {
      isFuriganaActive: false,
      isStudyModeOn: () => sandbox.study === true,
      applyWordDisplaySettings: ({ studyMode }) => { sandbox.study = studyMode; },
      askBackground: async (message) => { sent.push(message.action); return { success: true }; },
      document: { body: {}, querySelector: () => null },
      chrome: { storage: { sync: { get: async (query) => query, set: async (value) => { saved.push({ ...value }); } } } },
    };
    sandbox.window = sandbox;
    sandbox.top = sandbox;
    vm.runInNewContext(`${source}
      renderPageDockLabels = closePageDockMenu = closePageDockPanel = hidePageDockPill = () => {};
      removePageDock = () => { pageDock = null; };
      pageDockEnabled = true;
      pageDock = { furigana: { getAttribute: () => null, setAttribute() {}, removeAttribute() {} } };
      globalThis.dockShown = () => Boolean(pageDock);
      globalThis.pressStudy = () => togglePageDockStudy(pageDock);
      globalThis.turnOff = () => { pageDockEnabled = false; };`, sandbox);
    // No furigana on the page yet (or any more), as while a page is still being processed.
    await sandbox.syncPageDock();
    assert.equal(sandbox.dockShown(), true);
    await sandbox.pressStudy();
    assert.deepEqual(saved, [{ studyMode: true }]);
    assert.deepEqual(sent, ['toggleFurigana']);
    sandbox.isFuriganaActive = true;
    sandbox.study = true;
    await sandbox.pressStudy();
    assert.deepEqual(saved.at(-1), { studyMode: false });
    assert.equal(sent.length, 1, 'furigana already shown stays shown');
    sandbox.turnOff();
    await sandbox.syncPageDock();
    assert.equal(sandbox.dockShown(), false);
  });
  test(`${browserName} dock levels are the ones Settings stores, from most furigana to least`, () => {
    const { pageDockLevels: levels, PAGE_DOCK_LEVELS: all } = loadDock(browserName);
    const at = (stored, japanese) => { const { system, at: index } = levels(stored, japanese); return { system, ...all[system][index] }; };
    assert.deepEqual(at({}), { system: 'jlpt', levelSystem: 'jlpt', jlptLevel: 5 });
    assert.deepEqual(at({ levelSystem: 'jlpt', jlptLevel: 3 }, true), { system: 'jlpt', levelSystem: 'jlpt', jlptLevel: 3 });
    assert.equal(at({ levelSystem: 'jlpt', jlptLevel: 5 }, true).system, 'grade', 'Japanese readers step through school grades');
    assert.deepEqual(at({ levelSystem: 'grade', gradeLevel: 7 }), { system: 'grade', levelSystem: 'grade', gradeLevel: 7 });
    assert.equal(at({ levelSystem: 'grade', gradeLevel: 'x' }).gradeLevel, 4);
    assert.deepEqual(Array.from(all.jlpt, (level) => level.jlptLevel), [5, 4, 3, 2, 1, 6]);
  });
}
