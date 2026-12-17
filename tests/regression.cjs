const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');

function load(entry, overrides = {}) {
  const { text } = buildSync({ entryPoints: [path.join(__dirname, '..', entry)], bundle: true,
    platform: 'node', format: 'cjs', supported: { 'dynamic-import': false }, external: ['obsidian', 'electron'], write: false }).outputFiles[0];
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'window', 'navigator', text)(
    (id) => overrides[id] ?? require(id), module, module.exports, overrides.window ?? {}, overrides.navigator ?? {});
  return module.exports;
}

class Control extends EventTarget {
  constructor(value) { super(); this.value = value; this.selectionStart = this.selectionEnd = value.length; }
  focus() { this.focused = true; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
}
function send(control, type, properties) {
  const event = new Event(type, { cancelable: true });
  Object.assign(event, properties);
  control.dispatchEvent(event);
  return event;
}
const { bindTitleToBody } = load('src/components/TitleBodyInput.ts', { obsidian: { Notice: class {} } });

test('Manual ordering preserves filtered-out memo positions', () => {
  const { mergeVisibleOrder } = load('src/components/MemoReorder.ts');
  assert.deepEqual(mergeVisibleOrder(['a', 'hidden', 'b', 'c'], ['c', 'a', 'b']), ['c', 'hidden', 'a', 'b']);
  assert.deepEqual(mergeVisibleOrder(['a', 'b'], ['a', 'b']), ['a', 'b']);
});
test('Touch drag saves the new order and Escape restores the original order', () => {
  const { armMemoReorder } = load('src/components/MemoReorder.ts');
  const doc = new EventTarget();
  let nextFrame;
  doc.defaultView = { requestAnimationFrame(fn) { nextFrame = fn; return 1; }, cancelAnimationFrame() {} };
  const host = { children: [], ownerDocument: doc, scrollTop: 0,
    getBoundingClientRect: () => ({ top: 0, bottom: 500 }),
    insertBefore(item, next) { this.children = this.children.filter(n => n !== item); const i = next ? this.children.indexOf(next) : this.children.length; this.children.splice(i, 0, item); },
    appendChild(item) { this.insertBefore(item, null); } };
  for (const name of ['a', 'b', 'c']) {
    const item = new EventTarget();
    Object.assign(item, { dataset: { memoPath: name }, addClass() {}, removeClass() {}, removeAttribute() {}, focus() {},
      setPointerCapture(id) { this.pointer = id; }, hasPointerCapture(id) { return this.pointer === id; }, releasePointerCapture() { this.pointer = undefined; },
      getBoundingClientRect() { return { top: host.children.indexOf(this) * 100, height: 100 }; } });
    host.children.push(item);
  }
  let saved;
  const a = host.children[0];
  armMemoReorder(host, a, paths => { saved = paths; });
  send(a, 'pointerdown', { button: 0, pointerId: 7, clientY: 50 });
  send(doc, 'pointermove', { pointerId: 7, clientY: 350 });
  nextFrame();
  send(doc, 'pointerup', { pointerId: 7 });
  assert.deepEqual(saved, ['b', 'c', 'a']);
  armMemoReorder(host, a, () => assert.fail('Canceled drag must not save'));
  host.insertBefore(a, host.children[0]);
  send(doc, 'keydown', { key: 'Escape' });
  assert.deepEqual(host.children.map(n => n.dataset.memoPath), ['b', 'c', 'a']);
});
test('Resizing measures a hidden clone without collapsing the live editor', () => {
  const { resizeEditor } = load('src/components/EditorSizing.ts');
  const writes = [];
  const style = new Proxy({}, { set(target, key, value) { writes.push([key, value]); target[key] = value; return true; } });
  let removed = false;
  const clone = { style: {}, scrollHeight: 240, removeAttribute() {}, setAttribute() {}, remove() { removed = true; } };
  const textarea = { value: 'first\nsecond', style, cloneNode: () => clone, getBoundingClientRect: () => ({ width: 500 }),
    parentElement: { appendChild() {} }, ownerDocument: { defaultView: { getComputedStyle: () => ({ borderTopWidth: '1', borderBottomWidth: '1' }) } } };
  resizeEditor(textarea);
  assert.deepEqual(writes, [['height', '242px']]);
  assert.equal(clone.value, textarea.value);
  assert.equal(removed, true);
});

test('Enter splits the title at the caret and preserves existing body', () => {
  const title = new Control('标题后半段'), body = new Control('已有正文');
  title.setSelectionRange(2, 2);
  bindTitleToBody(title, body);
  assert.equal(send(title, 'keydown', { key: 'Enter' }).defaultPrevented, true);
  assert.equal(title.value, '标题');
  assert.equal(body.value, '后半段\n已有正文');
  assert.equal(body.focused, true);
  assert.equal(body.selectionStart, 0);
});
test('Mobile beforeinput moves focus and IME confirmation does not split title', () => {
  const title = new Control('标题'), body = new Control('');
  bindTitleToBody(title, body);
  assert.equal(send(title, 'keydown', { key: 'Enter', isComposing: true }).defaultPrevented, false);
  assert.equal(body.focused, undefined);
  assert.equal(send(title, 'beforeinput', { inputType: 'insertParagraph' }).defaultPrevented, true);
  assert.equal(body.focused, true);
  assert.equal(title.value, '标题');
});
test('Pasting multiple lines keeps one title line and places remaining lines in body', () => {
  const title = new Control(''), body = new Control('旧正文');
  bindTitleToBody(title, body);
  send(title, 'paste', { clipboardData: { getData: () => '标题\r\n内容1\r\n内容2' } });
  assert.equal(title.value, '标题');
  assert.equal(body.value, '内容1\n内容2\n旧正文');
});

test('Desktop export preserves every binary byte including nulls and high bytes', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'memos-export-test-'));
  try {
    const dest = path.join(dir, '中文附件.zip');
    const bytes = Uint8Array.from({ length: 65537 }, (_, i) => i % 256);
    const { exportBinaryFile } = load('src/services/FileExport.ts', {
      obsidian: { Platform: { isDesktop: true, isDesktopApp: true }, Notice: class {} },
      electron: { remote: { dialog: { showSaveDialog: async () => ({ filePath: dest }) } } },
    });
    await exportBinaryFile({}, bytes.buffer, '中文附件.zip', 'application/zip');
    assert.deepEqual(await readFile(dest), Buffer.from(bytes));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('Configured desktop download folder saves without overwriting or loading Electron', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'memos-default-download-'));
  try {
    const { exportBinaryFile } = load('src/services/FileExport.ts', {
      obsidian: { Platform: { isDesktop: true, isDesktopApp: true }, Notice: class {} },
    });
    const app = { loadLocalStorage: () => dir };
    await exportBinaryFile(app, new Uint8Array([1]).buffer, 'report.pdf', '');
    await exportBinaryFile(app, new Uint8Array([2]).buffer, 'report.pdf', '');
    assert.deepEqual(await readFile(path.join(dir, 'report.pdf')), Buffer.from([1]));
    assert.deepEqual(await readFile(path.join(dir, 'report (1).pdf')), Buffer.from([2]));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('Canceling export never writes a file', async () => {
  let written = false;
  const { exportBinaryFile } = load('src/services/FileExport.ts', {
    obsidian: { Platform: { isDesktop: true, isDesktopApp: true }, Notice: class {} },
    electron: { remote: { dialog: { showSaveDialog: async () => ({ canceled: true }) } } },
    'fs/promises': { writeFile: () => { written = true; } },
  });
  await exportBinaryFile({}, new ArrayBuffer(0), 'file.zip', 'application/zip');
  assert.equal(written, false);
});
test('Mobile default download folder saves into the vault without a share dialog', async () => {
  const files = new Set(['Downloads', 'Downloads/photo.png']);
  const written = [];
  const app = { loadLocalStorage: () => 'Downloads', vault: {
    getAbstractFileByPath: name => files.has(name),
    createBinary: (name, data) => written.push([name, Array.from(new Uint8Array(data))]),
  } };
  const { exportBinaryFile } = load('src/services/FileExport.ts', {
    obsidian: { Platform: { isDesktop: false }, normalizePath: path => path, Notice: class {} },
  });
  await exportBinaryFile(app, Uint8Array.from([0, 255]).buffer, 'photo.png', 'image/png');
  assert.deepEqual(written, [['Downloads/photo (1).png', [0, 255]]]);
});
test('Mobile native export passes base64 binary and shares the resulting file URI', async () => {
  const bytes = Uint8Array.from([80, 75, 3, 4, 0, 128, 255]);
  let options, shared;
  const { exportBinaryFile } = load('src/services/FileExport.ts', {
    obsidian: { Platform: { isDesktop: false }, FuzzySuggestModal: class { setPlaceholder() {} open() { this.onChooseItem(this.getItems()[0]); } }, arrayBufferToBase64: data => Buffer.from(data).toString('base64') },
    window: { Capacitor: { Plugins: {
      Filesystem: { writeFile: async o => { options = o; return { uri: 'file:///cache/file.zip' }; } },
      Share: { share: async o => { shared = o; } },
    } } },
  });
  await exportBinaryFile({ vault: { getAllFolders: () => [] } }, bytes.buffer, 'file.zip', 'application/zip');
  assert.deepEqual(Buffer.from(options.data, 'base64'), Buffer.from(bytes));
  assert.equal(options.encoding, undefined);
  assert.equal(options.directory, 'CACHE');
  assert.equal(shared.url, 'file:///cache/file.zip');
});
test('Display cards omit the plugin action menu and generated URL list', () => {
  const { MemoCard } = load('src/components/MemoCard.ts', { obsidian: {} });
  assert.equal(MemoCard.prototype.openMenu, undefined);
  assert.equal(MemoCard.prototype.renderDetectedLinks, undefined);
});

test('Sidebar drop commits once on release; touch scrolling and canceled gestures do not reorder', () => {
  const { bindSidebarDrag } = load('src/components/MemoReorder.ts');
  const doc = new EventTarget();
  const win = new EventTarget();
  let hold;
  Object.assign(win, { setTimeout(fn) { hold = fn; return 1; }, clearTimeout() { hold = undefined; },
    requestAnimationFrame() { return 1; }, cancelAnimationFrame() {} });
  doc.defaultView = win;
  const classes = () => { const values = new Set(); return { addClass: n => values.add(n),
    removeClass: (...names) => names.forEach(n => values.delete(n)), hasClass: n => values.has(n) }; };
  const host = { ...classes(), children: [], parentElement: null, contains: n => host.children.includes(n) };
  for (const [i, key] of ['a', 'b', 'c'].entries()) {
    const row = Object.assign(new EventTarget(), classes(), { dataset: { sortKey: key, sortGroup: 'memo' },
      ownerDocument: doc, isConnected: true, parentElement: host, closest() { return this; },
      setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {},
      getBoundingClientRect: () => ({ top: i * 40, bottom: (i + 1) * 40, height: 40 }) });
    host.children.push(row);
  }
  const [first, , last] = host.children;
  doc.elementFromPoint = () => last;
  const saved = [];
  bindSidebarDrag(first, first, 'memo', keys => saved.push(keys));
  const down = { button: 0, pointerId: 7, isPrimary: true, clientX: 15, clientY: 10 };
  const moved = { ...down, clientY: 115, pointerType: 'touch' };
  send(first, 'pointerdown', down);
  send(doc, 'pointermove', moved);
  send(doc, 'pointerup', moved);
  assert.equal(hold, undefined);
  assert.equal(saved.length, 0);
  send(first, 'pointerdown', down);
  hold();
  send(doc, 'pointercancel', moved);
  assert.equal(saved.length, 0);
  for (const pointerType of ['mouse', 'touch']) {
    send(first, 'pointerdown', down);
    if (pointerType === 'touch') hold();
    send(doc, 'pointermove', { ...moved, pointerType });
    send(doc, 'pointerup', moved);
    assert.deepEqual(saved.at(-1), ['b', 'c', 'a']);
    assert.equal(host.hasClass('is-arranging'), false);
  }
  assert.equal(saved.length, 2);
});

test('Desktop upload remembers the source directory across picks and preserves native file paths', async () => {
  const source = path.join(path.resolve('photos'), 'image.png');
  let seed, lastOptions, cancel = false;
  const app = {
    loadLocalStorage() { return seed; },
    saveLocalStorage(key, value) { seed = value; },
  };
  const { pickUploadFiles, getDesktopUploadPath } = load('src/services/UploadPicker.ts', {
    obsidian: { Platform: { isDesktop: true, isDesktopApp: true } },
    electron: { remote: { dialog: { showOpenDialog(options) {
      lastOptions = options;
      return { canceled: cancel, filePaths: cancel ? [] : [source] };
    } } } },
    'fs/promises': { readFile: async () => Uint8Array.from([0, 255, 1]) },
  });
  const [file] = await pickUploadFiles(app, '*/*', () => 'image/png');
  assert.equal(await getDesktopUploadPath(file), source);
  assert.equal(file.type, 'image/png');
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [0, 255, 1]);
  cancel = true;
  assert.deepEqual(await pickUploadFiles(app, '*/*', () => ''), []);
  assert.equal(lastOptions.defaultPath, path.dirname(source));
  assert.equal(seed, path.dirname(source));
});

test('Reading Copy uses the editor label and copies exactly the text selected before the menu opened', async () => {
  let copy, title, icon, copied;
  class Menu {
    addItem(configure) {
      configure({ setTitle(value) { title = value; return this; }, setIcon(value) { icon = value; return this; },
        setDisabled() { return this; }, onClick(callback) { copy = callback; } });
    }
    showAtMouseEvent() {}
  }
  const api = load('src/components/TextEditingMenu.ts', {
    obsidian: { Menu }, navigator: { clipboard: { async writeText(text) { copied = text; } } },
  });
  let text = '  选择\n部分 ';
  const node = {};
  const selected = { isCollapsed: false, anchorNode: node, focusNode: node, toString: () => text };
  const container = { ownerDocument: { getSelection: () => selected }, contains: n => n === node };
  const event = new Event('contextmenu', { cancelable: true });
  assert.equal(api.openReadingCopyMenu(container, event), true);
  assert.ok(event.defaultPrevented);
  assert.equal(title, '复制');
  assert.equal(icon, 'copy');
  text = '';
  await copy();
  assert.equal(copied, '  选择\n部分 ');
  selected.focusNode = {};
  assert.equal(api.openReadingCopyMenu(container, event), false);
});

test('Images and external attachments open without creating an Obsidian leaf', async () => {
  class TFile {}
  class Modal {
    constructor() {
      this.modalEl = { addClass() {} };
      this.contentEl = { createEl(tag, options) { assert.equal(tag, 'img'); assert.equal(options.attr.src, 'image-preview'); } };
    }
    setTitle() {}
    open() { previewed = true; }
  }
  let previewed = false, opened;
  const file = Object.assign(new TFile(), { path: 'files/照片.png', name: '照片.png' });
  const app = { vault: { getAbstractFileByPath: () => file, getResourcePath: () => 'image-preview' },
    openWithDefaultApp: async path => { opened = path; } };
  const { AttachmentService } = load('src/services/AttachmentService.ts', { obsidian: { TFile, Modal, FuzzySuggestModal: class {} } });
  const service = new AttachmentService(app, {}, () => ({}));
  await service.openAttachment({ path: file.path, name: file.name, mime: 'image/png' });
  assert.ok(previewed);
  // No workspace is provided: allocating a leaf for any of these must fail.
  for (const name of ['report.DOCX', '思维导图.xmind', '表格.xlsx', '备份.zip', '文档.pdf', '笔记.md', '声音.mp3', '未知.abc']) {
    file.path = 'files/' + name;
    file.name = name;
    await service.openAttachment({ path: file.path, name: file.name, mime: 'application/octet-stream' });
    assert.equal(opened, file.path);
  }
});

test('Even registered attachment types use the system app; an external-open failure creates no tab', async () => {
  class TFile {}
  const notices = [], internal = [], external = [];
  let file;
  const app = {
    vault: { getAbstractFileByPath: () => file },
    viewRegistry: { getTypeByExtension: extension => ({ md: 'markdown', pdf: 'pdf', custom: 'plugin-view' })[extension] },
    workspace: { getLeaf: () => ({ openFile: async file => internal.push(file.path) }) },
    openWithDefaultApp: async path => { external.push(path); throw new Error('系统应用不可用'); },
  };
  const { AttachmentService } = load('src/services/AttachmentService.ts', {
    obsidian: { TFile, Notice: class { constructor(text) { notices.push(text); } }, FuzzySuggestModal: class {} },
  });
  const service = new AttachmentService(app, {}, () => ({}));
  for (const extension of ['md', 'pdf', 'custom', 'xmind']) {
    file = Object.assign(new TFile(), { path: 'files/test.' + extension, name: 'test.' + extension, extension });
    await service.openAttachment({ path: file.path, name: file.name, mime: 'application/octet-stream' });
  }
  assert.deepEqual(internal, []);
  assert.deepEqual(external, ['files/test.md', 'files/test.pdf', 'files/test.custom', 'files/test.xmind']);
  assert.match(notices[0], /系统应用不可用/);
});

test('Sidebar copy and title paste omit storage blank lines while preserving indentation and paragraph breaks', () => {
  const { memoClipboardText } = load('src/utils.ts', { obsidian: {} });
  assert.equal(memoClipboardText('\r\n\r\n\r\n\t\r\n    正文\r\n\r\n下一段'), '    正文\n\n下一段');
  const text = memoClipboardText('标题\n\n\n正文\n\n下一段');
  assert.equal(text, '标题\n正文\n\n下一段');
  const title = new Control(''), body = new Control('');
  bindTitleToBody(title, body);
  send(title, 'paste', { clipboardData: { getData: () => text } });
  assert.equal(title.value, '标题');
  assert.equal(body.value, '正文\n\n下一段');
});

test('Upload, re-read the memo and download everyday file types without changing names or bytes', async () => {
  const fs = require('node:fs/promises');
  const dir = await mkdtemp(path.join(tmpdir(), 'memos-attachment-flow-'));
  try {
    const output = path.join(dir, 'exports');
    const longName = '设备'.repeat(40) + '.pdf';
    const names = ['报告.docx', '表格.XLSX', '演示.pptx', longName, '旧文档.doc', '数据.csv',
      '文本.txt', '笔记.md', '照片.jpg', '截屏.png', '手机.heic', '录像.mp4', '录音.m4a',
      '备份.zip', '素材.7z', '设置.json', '未知格式.abc', '空文件.txt'];
    const sources = names.map(name => path.join(dir, name));
    const bytes = names.map((name, i) => name === '空文件.txt' ? Buffer.alloc(0) : Buffer.from([0, i, 31, 127, 128, 254, 255]));
    await Promise.all(sources.map((name, i) => fs.writeFile(name, bytes[i])));

    class TFile { constructor(path) { this.path = path; this.name = path.split('/').pop(); this.stat = { ctime: 1, mtime: 1 }; } }
    class TFolder {}
    const nodes = new Map();
    const vault = {
      getAbstractFileByPath: path => nodes.get(path),
      createFolder: async path => nodes.set(path, new TFolder()),
      create: async (path, text) => { const file = Object.assign(new TFile(path), { text }); nodes.set(path, file); return file; },
      read: async file => file.text, cachedRead: async file => file.text,
      modify: async (file, text) => { file.text = text; },
      async createBinary(path, buffer) {
        assert.ok(Buffer.byteLength(path.split('/').pop()) <= 255);
        assert.ok(!nodes.has(path));
        const file = Object.assign(new TFile(path), { buffer: buffer.slice(0) });
        nodes.set(path, file);
        return file;
      },
      readBinary: async file => file.buffer.slice(0),
    };
    const environment = {
      obsidian: { normalizePath: path => path, TFile, TFolder, FuzzySuggestModal: class {},
        parseYaml: JSON.parse, stringifyYaml: JSON.stringify, Notice: class {},
        Platform: { isDesktop: true, isDesktopApp: true } },
      electron: { remote: { dialog: { showOpenDialog: async () => ({ filePaths: sources }) } } },
    };
    const app = { vault, metadataCache: { getFileCache: () => null }, loadLocalStorage: () => output, saveLocalStorage() {} };
    const settings = () => ({ memoFolder: 'Memos', attachmentFolder: '' });
    const { MemoRepository } = load('src/services/MemoRepository.ts', environment);
    const repo = new MemoRepository(app, settings);
    const { AttachmentService } = load('src/services/AttachmentService.ts', environment);
    const service = new AttachmentService(app, repo, settings);
    const memo = await repo.createMemo('', { allowEmpty: true });
    assert.equal(await service.addExternalAttachments(memo.file), names.length);
    const stored = await repo.getMemo(memo.file);
    assert.deepEqual(stored.attachments.map(a => a.name), names);
    for (const [i, attachment] of stored.attachments.entries()) {
      assert.equal(attachment.size, bytes[i].length);
      assert.equal(path.extname(attachment.path), path.extname(names[i]));
      if (names[i] !== '未知格式.abc') assert.notEqual(attachment.mime, 'application/octet-stream');
      await service.downloadAttachment(attachment);
      assert.deepEqual(await fs.readFile(path.join(output, names[i])), bytes[i]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Queued and attachment-only records keep their submitted notebook in the written file', async () => {
  const { MemoRepository } = load('src/services/MemoRepository.ts', { obsidian: {
    normalizePath: value => value, stringifyYaml: value => JSON.stringify(value),
  } });
  const settings = { memoFolder: 'Memos', activeMemoNotebookId: 'travel' };
  const files = [];
  const repo = new MemoRepository({ vault: { create: async (name, markdown) => {
    files.push(markdown);
    return { path: name };
  } } }, () => settings);
  repo.ensureFolder = async () => {};
  repo.getUniqueMemoPath = () => 'new.md';
  repo.readMemo = async file => ({ file });
  const first = repo.createMemo('hello');
  settings.activeMemoNotebookId = 'other';
  const options = { notebookId: 'private', allowEmpty: true };
  const second = repo.createMemo('', options);
  options.notebookId = 'other';
  await Promise.all([first, second]);
  assert.deepEqual(files.map(markdown => JSON.parse(markdown.split('\n')[1]).notebookId), ['travel', 'private']);
});

test('Expanding a notebook selects it without closing the mobile sidebar', async () => {
  const { MemosView } = load('src/views/MemosView.ts', { obsidian: {
    ItemView: class {}, Modal: class {}, FuzzySuggestModal: class {}, PluginSettingTab: class {},
  } });
  const view = { plugin: { settings: { activeMemoNotebookId: 'default' }, saveSettings: async () => {} },
    renderMobileLibrary() {}, refresh: async () => {} };
  await MemosView.prototype.selectNotebook.call(view, { id: 'travel', private: false }, false);
  assert.equal(view.activeNotebookId, 'travel');
  assert.equal(view.expandedNotebookId, 'travel');
  assert.equal(view.plugin.settings.activeMemoNotebookId, 'travel');
  assert.equal(view.mobileDetail, false);
});

test('Mobile double tap enters editing exactly once and ignores a hold, selection, or pan', () => {
  const { bindMobileDoubleTap } = load('src/components/MobileDoubleTap.ts');
  const root = new EventTarget();
  let edits = 0, selectable = true;
  bindMobileDoubleTap(root, () => selectable, () => { edits++; });
  const pointer = (type, t, y = 0) => {
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, 'timeStamp', { value: t });
    Object.assign(event, { button: 0, pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: 0, clientY: y });
    root.dispatchEvent(event);
    return event;
  };
  const tap = t => { pointer('pointerdown', t); pointer('pointerup', t + 50); };
  tap(10); tap(150);
  assert.equal(edits, 1);
  assert.equal(pointer('click', 205).defaultPrevented, true);
  pointer('pointerdown', 500); pointer('pointerup', 1000); tap(1040);
  tap(1800); pointer('pointerdown', 1900); pointer('pointermove', 1910, 100); pointer('pointerup', 1940);
  selectable = false;
  tap(2200); tap(2300);
  assert.equal(edits, 1);
});

test('New memo shortcut focuses the body on desktop and mobile without a delayed title focus', () => {
  const { MemosView } = load('src/views/MemosView.ts', { obsidian: {
    ItemView: class {}, Modal: class {}, FuzzySuggestModal: class {}, PluginSettingTab: class {},
  } });
  for (const mobile of [false, true]) {
    const body = new Control('');
    MemosView.prototype.composerFocus.call({ isMobileLayout: () => mobile, detailContentEl: {
      querySelector: selector => selector === '.obsidian-memos-composer__input' ? body : null,
    } });
    assert.equal(body.focused, true);
  }
});

test('Body paste menu replaces only the selected body range even if the menu moves the caret', async () => {
  const actions = new Map();
  class Menu {
    addItem(build) {
      let label;
      build({ setTitle(value) { label = value; return this; }, setIcon() { return this; }, setDisabled() { return this; },
        onClick(fn) { actions.set(label, fn); return this; } });
    }
    onHide() {}
    showAtMouseEvent() {}
  }
  const { openTextEditingMenu } = load('src/components/TextEditingMenu.ts', {
    obsidian: { Menu }, navigator: { clipboard: { readText: async () => '第一行\nhttps://example.com' } },
  });
  const title = new Control('原标题'), body = new Control('前abc后');
  body.classList = { add() {}, remove() {} };
  body.setRangeText = function(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end); };
  bindTitleToBody(title, body);
  body.setSelectionRange(1, 4);
  openTextEditingMenu(body, { preventDefault() {}, stopPropagation() {} });
  body.setSelectionRange(0, 0);
  actions.get('粘贴')();
  await Promise.resolve();
  assert.equal(title.value, '原标题');
  assert.equal(body.value, '前第一行\nhttps://example.com后');
  assert.equal(body.focused, true);
});

test('Mobile text selection picks the touched URL or Han character and only opens a complete HTTP(S) selection', () => {
  const { initialWord, selectedWebUrl } = load('src/components/MobileSelection.ts', { obsidian: {} });
  const text = '请到https://example.org/a?q=7，继续';
  const [a, b] = initialWord(text, text.indexOf('org'));
  assert.equal(text.slice(a, b), 'https://example.org/a?q=7');
  assert.deepEqual(initialWord(text, 1), [1, 2]);
  assert.equal(selectedWebUrl('  HTTP://example.org:8080/a  '), 'http://example.org:8080/a');
  for (const invalid of ['javascript:alert(1)', 'file:///etc/test', 'https://', 'https://a.example and text',
      'https://user:pass@example.org', 'https://example.org\nother']) {
    assert.equal(selectedWebUrl(invalid), undefined);
  }
});

test('New pins precede saved ranks, unpin removes their rank, repin returns to the front', async () => {
  const { MemoRepository } = load('src/services/MemoRepository.ts', { obsidian: {} });
  const settings = { pinnedMemoOrder: ['old'] };
  const file = { path: 'new' };
  let pinned = false, saves = 0;
  const repo = new MemoRepository({}, () => settings, async () => { saves++; });
  repo.requireFile = () => file;
  repo.updateFrontmatter = async (f, change) => { const meta = { pinned }; change(meta); pinned = meta.pinned; };
  repo.readMemo = async () => ({ pinned });
  await repo.togglePinned(file);
  assert.deepEqual(settings.pinnedMemoOrder, ['new', 'old']);
  await repo.togglePinned(file);
  assert.deepEqual(settings.pinnedMemoOrder, ['old']);
  await repo.togglePinned(file);
  assert.deepEqual(settings.pinnedMemoOrder, ['new', 'old']);
  assert.equal(saves, 3);
});
test('Title overflow preserves Unicode and moves into the body', () => {
  const title = new Control('中'.repeat(85) + '😀'), body = new Control('正文');
  bindTitleToBody(title, body);
  send(title, 'input', {});
  assert.equal(Buffer.byteLength(title.value), 252);
  assert.equal(body.value, '中😀\n正文');
});
test('Desktop whole-card menu copies selection, body-only text, and full content with title', async () => {
  const entries = [], copied = [];
  class Menu {
    addItem(fn) {
      const item = {
        setTitle(t) { this.title = t; return this; },
        setIcon() { return this; },
        setDisabled(v) { this.disabled = v; return this; },
        onClick(fn) { this.click = fn; return this; },
      };
      fn(item);
      entries.push(item);
    }
    showAtMouseEvent() {}
  }
  const { openReadingCopyMenu } = load('src/components/TextEditingMenu.ts', {
    obsidian: { Menu },
    navigator: { clipboard: { writeText: async t => copied.push(t) } },
  });
  const node = {};
  const selection = { isCollapsed: false, anchorNode: node, focusNode: node, toString: () => '选中片段' };
  const container = { ownerDocument: { getSelection: () => selection }, contains: n => n === node };
  openReadingCopyMenu(container, new Event('contextmenu', { cancelable: true }), '标题\n\n正文内容');
  assert.deepEqual(entries.map(e => e.title), ['复制', '复制文本', '复制所有']);
  assert.deepEqual(entries.map(e => e.disabled), [false, false, false]);
  for (const entry of entries) await entry.click();
  assert.deepEqual(copied, ['选中片段', '正文内容', '标题\n正文内容']);

  entries.length = 0;
  openReadingCopyMenu({}, new Event('contextmenu', { cancelable: true }), '标题\n\n正文内容');
  assert.deepEqual(entries.map(e => e.title), ['复制', '复制文本', '复制所有']);
  assert.deepEqual(entries.map(e => e.disabled), [true, false, false]);
});

test('Mobile line spacing selects nearby text, while distant card padding remains blank', () => {
  const { nearestTextPoint } = load('src/components/MobileSelection.ts', { obsidian: {} });
  const line = (top, bottom) => ({ left: 20, right: 150, top, bottom, height: bottom-top, width:130 });
  const rects = [line(50,70),line(90,110)];
  assert.deepEqual(nearestTextPoint(rects, 60, 80), {x:60,y:60});
  assert.deepEqual(nearestTextPoint(rects, 60, 86), {x:60,y:100});
  assert.equal(nearestTextPoint(rects, 260, 80), undefined);
  assert.equal(nearestTextPoint(rects, 60, 180), undefined);
});
test('Move targets omit the source and can move into a private notebook without opening it', async () => {
  const entries = [];
  const environment = { obsidian: {
    ItemView: class {}, Modal: class {}, FuzzySuggestModal: class {}, PluginSettingTab: class {}, Notice: class {},
    Menu: class {
      addItem(fn) { const entry={setTitle(v){this.title=v;return this;},setIcon(){return this;},onClick(fn){this.click=fn;}};fn(entry);entries.push(entry); }
      showAtMouseEvent(){}
    }
  } };
  const { MemosView } = load('src/views/MemosView.ts', environment);
  const moved = [];
  const view = { activeNotebookId:'default', plugin:{settings:{memoNotebooks:[{id:'default',name:'source'},{id:'private',name:'private',private:true}]},
    repository:{moveMemoToNotebook:async (file,id)=>moved.push(id)}},
    refresh:async()=>{}, moveMemo: MemosView.prototype.moveMemo };
  const memo={notebookId:'default',file:{path:'a.md'}};
  MemosView.prototype.openMoveMenu.call(view,memo,{});
  assert.deepEqual(entries.map(e=>e.title),['private']);
  await view.moveMemo(memo,'private');
  assert.deepEqual(moved,['private']);
  assert.equal(view.activeNotebookId,'default');
});

test('Mouse double click in mobile emulation enters editing and does not immediately exit', () => {
  const { bindMobileDoubleTap } = load('src/components/MobileDoubleTap.ts');
  const root = new EventTarget();
  let edits = 0, editing = false;
  bindMobileDoubleTap(root, () => !editing, () => { edits++; editing = true; });
  const sendAt = (name, time) => {
    const event = new Event(name, { cancelable: true });
    Object.assign(event, { button: 0, pointerType: 'mouse', pointerId: 1, isPrimary: true, clientX: 20, clientY: 40 });
    Object.defineProperty(event, 'timeStamp', { value: time });
    root.dispatchEvent(event);
    return event;
  };
  sendAt('pointerdown', 10); sendAt('pointerup', 40); sendAt('click', 41);
  sendAt('pointerdown', 150); sendAt('pointerup', 180);
  assert.equal(sendAt('click', 181).defaultPrevented, true);
  sendAt('dblclick', 182);
  assert.equal(edits, 1);
});

test('Mobile upload routes album, camera and files to the intended system picker', async () => {
  for (const source of ['album', 'camera', 'files']) {
    let input;
    const selected = { name: 'sample.png' };
    const app = { workspace: { containerEl: {
      createEl() {
        input = new EventTarget();
        Object.assign(input, {
          attributes: {}, setAttribute(k, v) { this.attributes[k] = v; }, remove() { this.removed = true; },
          files: [selected], click() { this.dispatchEvent(new Event('change')); },
        });
        return input;
      },
    } } };
    const { pickUploadFiles } = load('src/services/UploadPicker.ts', { obsidian: { Platform: { isDesktop: true, isDesktopApp: true } } });
    assert.deepEqual(await pickUploadFiles(app, '*/*', () => '', source), [selected]);
    assert.equal(input.accept, source === 'album' ? 'image/*,video/*' : source === 'camera' ? 'image/*' : '*/*');
    assert.equal(input.attributes.capture, source === 'camera' ? 'environment' : undefined);
    assert.equal(input.multiple, source !== 'camera');
    assert.ok(input.removed);
  }
});

test('Sidebar uses arrival order across clients despite stale manual ranks and input order', () => {
  const { MemosView } = load('src/views/MemosView.ts', { obsidian: {
    ItemView: class {}, Modal: class {}, FuzzySuggestModal: class {}, PluginSettingTab: class {},
  } });
  const memo = (path, order, pinned = false) => ({ file: { path }, pinned, frontmatter: { notebookMoveOrder: order } });
  const view = { plugin: { settings: { sidebarMemoOrder: ['b', 'a', 'old'], pinnedMemoOrder: ['pin'] } } };
  const items = [memo('b', 200), memo('old'), memo('a', 100), memo('pin', undefined, true)];
  for (const input of [items, [...items].reverse()]) {
    assert.deepEqual(MemosView.prototype.sidebarOrder.call(view, input).map(m => m.file.path), ['pin', 'a', 'b', 'old']);
  }
});

test('Mobile never loads Electron for desktop dialogs or upload paths', async () => {
  const overrides = { obsidian: { Platform: { isDesktopApp: false } } };
  const { getDesktopDialog } = load('src/services/DesktopDialog.ts', overrides);
  const { getDesktopUploadPath } = load('src/services/UploadPicker.ts', overrides);
  assert.equal(await getDesktopDialog(), undefined);
  assert.equal(await getDesktopUploadPath({ path: 'desktop-only' }), '');
});

test('Global search spans all unlocked notebooks while keeping locked private notebooks hidden', async () => {
  const { MemosView } = load('src/views/MemosView.ts', { obsidian: {
    ItemView: class {}, Modal: class {}, FuzzySuggestModal: class {}, PluginSettingTab: class {},
  } });
  const makeMemo = (path, notebookId, content) => ({
    file: { path, basename: path },
    notebookId,
    content,
    tags: [],
    attachments: [],
    type: 'note',
    completed: false,
    archived: false,
    pinned: false,
    frontmatter: {},
  });
  const view = {
    activeNotebookId: 'default',
    showTrash: false,
    searchQuery: '',
    refreshSequence: 1,
    unlockedNotebookIds: new Set(['default']),
    allMemos: [
      makeMemo('a.md', 'default', '共享关键词 alpha'),
      makeMemo('b.md', 'work', '共享关键词 beta'),
      makeMemo('c.md', 'private', '共享关键词 secret'),
    ],
    memos: [],
    plugin: {
      settings: {
        selectedTag: null,
        selectedFilter: 'all',
        memoNotebooks: [
          { id: 'default', name: '备忘录', private: false },
          { id: 'work', name: '工作', private: false },
          { id: 'private', name: '私密', private: true },
        ],
      },
    },
    getLockedNotebookIds: MemosView.prototype.getLockedNotebookIds,
    sidebarOrder: (items) => items,
    updateLayoutState() {},
    renderDetail: async () => {},
  };

  await MemosView.prototype.applyCurrentFilters.call(view);
  assert.deepEqual(view.memos.map(m => m.file.path), ['a.md']);

  view.searchQuery = '共享关键词';
  await MemosView.prototype.applyCurrentFilters.call(view);
  assert.deepEqual(view.memos.map(m => m.file.path), ['a.md', 'b.md']);

  view.unlockedNotebookIds.add('private');
  await MemosView.prototype.applyCurrentFilters.call(view);
  assert.deepEqual(view.memos.map(m => m.file.path), ['a.md', 'b.md', 'c.md']);
});

test('Remote attachments resolve across Unicode normalization, basename fallback, and Fast Note Sync cloud download', async () => {
  class TFile {
    constructor(filePath, buffer) {
      this.path = filePath;
      this.name = filePath.split('/').pop();
      this.buffer = buffer;
    }
  }
  const nfdName = 'cafe\u0301.pdf';
  const nfcPath = 'Memos/_attachments/20261128-caf\u00e9.pdf';
  const nfdFile = new TFile(`Memos/_attachments/20261128-${nfdName}`, Uint8Array.from([1, 2, 3, 4]).buffer);
  const movedFile = new TFile('Other/_attachments/20261128-unique.docx', Uint8Array.from([5, 6, 7]).buffer);
  const files = [nfdFile, movedFile];
  const exported = [];
  const notices = [];
  const dir = await mkdtemp(path.join(tmpdir(), 'memos-remote-dl-'));
  try {
    const app = {
      vault: {
        getAbstractFileByPath: (p) => files.find(f => f.path === p),
        getFiles: () => files,
        readBinary: async (f) => f.buffer.slice(0),
      },
      metadataCache: { getFirstLinkpathDest: () => null },
      loadLocalStorage: () => dir,
      plugins: {
        plugins: {
          'fast-note-sync': {
            settings: { api: 'https://sync.example', vault: 'main', apiToken: 'tok', cloudPreviewEnabled: true },
          },
        },
      },
    };
    const { AttachmentService } = load('src/services/AttachmentService.ts', {
      obsidian: {
        TFile,
        TFolder: class {},
        Modal: class {},
        FuzzySuggestModal: class {},
        Notice: class { constructor(msg) { notices.push(msg); } },
        Platform: { isDesktop: true, isDesktopApp: true },
        normalizePath: (p) => p,
        requestUrl: async ({ url }) => {
          exported.push(url);
          return { status: 200, headers: { 'content-type': 'application/octet-stream' }, arrayBuffer: Uint8Array.from([9, 8, 7]).buffer };
        },
      },
    });
    const service = new AttachmentService(app, { folder: 'Memos' }, () => ({ memoFolder: 'Memos', attachmentFolder: '' }));

    assert.equal(service.resolveAttachmentFile({ path: nfcPath, name: 'café.pdf', mime: 'application/pdf', managed: true }), nfdFile);
    assert.equal(service.resolveAttachmentFile({ path: 'Memos/_attachments/20261128-unique.docx', name: 'unique.docx', mime: 'application/octet-stream', managed: true }), movedFile);

    await service.downloadAttachment({ path: nfcPath, name: 'café.pdf', mime: 'application/pdf', size: 99, managed: true });
    assert.deepEqual(await readFile(path.join(dir, 'café.pdf')), Buffer.from([1, 2, 3, 4]));

    await service.downloadAttachment({ path: 'Memos/_attachments/cloud-only.bin', name: 'cloud-only.bin', mime: 'application/octet-stream', size: 3, managed: true });
    assert.ok(exported[0].includes('/api/file?'));
    assert.deepEqual(await readFile(path.join(dir, 'cloud-only.bin')), Buffer.from([9, 8, 7]));

    const emptyFile = new TFile('Memos/_attachments/empty.bin', new ArrayBuffer(0));
    files.push(emptyFile);
    await service.downloadAttachment({ path: emptyFile.path, name: 'empty.bin', mime: 'application/octet-stream', size: 120, managed: true });
    assert.match(notices.at(-1), /本地文件为空/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Mobile long-press extractSelectedText removes stray spaces, HTML indentation, and duplicate newlines', () => {
  const { extractSelectedText } = load('src/components/MobileSelection.ts', { obsidian: {} });
  const textNode = (text) => ({ nodeType: 3, textContent: text });
  const el = (tag, children = [], classes = []) => ({
    nodeType: 1,
    tagName: tag,
    childNodes: children,
    classList: { contains: (c) => classes.includes(c) },
  });
  const frag = (...children) => ({ nodeType: 11, childNodes: children });

  const single = frag(el('P', [textNode('  user@example.com\u00A0 ')]), textNode('\n'));
  assert.equal(extractSelectedText(single), 'user@example.com');

  const multi = frag(
    el('P', [textNode('第一行'), el('BR'), textNode('\n第二行 ')]),
    textNode('\n'),
    el('UL', [
      textNode('\n  '),
      el('LI', [textNode('项目一 ')]),
      textNode('\n  '),
      el('LI', [textNode('项目二')]),
      textNode('\n'),
    ]),
    el('PRE', [el('CODE', [textNode('  const x = 1;\n')]), el('BUTTON', [textNode('Copy')], ['copy-code-button'])]),
  );
  assert.equal(extractSelectedText(multi), '第一行\n第二行\n项目一\n项目二\n  const x = 1;');
});

test('Synced notebooks file round-trips cleanly and is excluded from memo listing', async () => {
  class TFile {
    constructor(filePath, text) {
      this.path = filePath;
      this.name = filePath.split('/').pop();
      this.extension = 'md';
      this.text = text;
      this.stat = { ctime: 1, mtime: 10 };
    }
  }
  class TFolder { constructor(children = []) { this.children = children; } }
  const nodes = new Map();
  const folder = new TFolder([]);
  nodes.set('Memos', folder);
  const vault = {
    getAbstractFileByPath: (p) => nodes.get(p),
    createFolder: async () => {},
    create: async (p, text) => { const f = new TFile(p, text); nodes.set(p, f); folder.children.push(f); return f; },
    read: async (f) => f.text,
    cachedRead: async (f) => f.text,
    modify: async (f, text) => { f.text = text; },
  };
  const { MemoRepository } = load('src/services/MemoRepository.ts', {
    obsidian: {
      TFile, TFolder, normalizePath: (p) => p, parseYaml: JSON.parse, stringifyYaml: JSON.stringify,
    },
  });
  const repo = new MemoRepository({ vault, metadataCache: { getFileCache: () => null } }, () => ({ memoFolder: 'Memos', activeMemoNotebookId: 'default' }));
  await repo.writeSyncedNotebooks([
    { id: 'default', name: '备忘录', private: false, pinned: true },
    { id: 'work', name: '工作', private: false, pinned: false },
  ], 1700000000000);
  await repo.createMemo('正文内容', { notebookId: 'work' });

  const synced = await repo.readSyncedNotebooks();
  assert.equal(synced.updatedAt, 1700000000000);
  assert.deepEqual(synced.notebooks.map(b => [b.id, b.name, b.pinned]), [['default', '备忘录', true], ['work', '工作', false]]);

  const memos = await repo.getMemos();
  assert.equal(memos.length, 1);
  assert.equal(memos[0].notebookId, 'work');
});

test('Mobile notebook long press opens the 3-item menu without selecting, and dragging closes it', () => {
  const { bindSidebarDrag } = load('src/components/MemoReorder.ts');
  const doc = new EventTarget();
  const win = new EventTarget();
  let hold;
  Object.assign(win, { setTimeout(fn) { hold = fn; return 1; }, clearTimeout() { hold = undefined; },
    requestAnimationFrame() { return 1; }, cancelAnimationFrame() {} });
  doc.defaultView = win;
  const classes = () => { const values = new Set(); return { addClass: n => values.add(n),
    removeClass: (...names) => names.forEach(n => values.delete(n)), hasClass: n => values.has(n) }; };
  const host = { ...classes(), children: [], parentElement: null, contains: n => host.children.includes(n) };
  const row = Object.assign(new EventTarget(), classes(), { dataset: { sortKey: 'book-1', sortGroup: 'book' },
    ownerDocument: doc, isConnected: true, parentElement: host, closest() { return this; },
    setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {},
    getBoundingClientRect: () => ({ top: 0, bottom: 40, height: 40 }) });
  host.children.push(row);
  doc.elementFromPoint = () => row;

  let opened = 0, closed = 0;
  bindSidebarDrag(row, row, 'book', () => {}, () => { opened += 1; return () => { closed += 1; }; });
  const down = { button: 0, pointerId: 3, isPrimary: true, pointerType: 'touch', clientX: 20, clientY: 20 };
  send(row, 'pointerdown', down);
  hold();
  assert.equal(opened, 1);
  send(doc, 'pointerup', down);
  assert.equal(closed, 0);
  assert.equal(send(row, 'click', {}).defaultPrevented, true);

  send(row, 'pointerdown', down);
  hold();
  assert.equal(opened, 2);
  send(doc, 'pointermove', { ...down, clientY: 60 });
  assert.equal(closed, 1);
  send(doc, 'pointerup', { ...down, clientY: 60 });
});

test('iPhone leaves editing to the system and keeps multiline title handling', () => {
  const env = { obsidian: { Platform: { isIosApp: true, isMobile: true, isPhone: true } } };
  const { openTextEditingMenu } = load('src/components/TextEditingMenu.ts', env);
  const { bindTitleToBody } = load('src/components/TitleBodyInput.ts', env);
  for (const type of ['paste', 'beforeinput']) {
    const title = new Control('前旧后'), body = new Control('原文');
    for (const field of [title, body]) {
      field.classList = new Set();
      openTextEditingMenu(field, { stopPropagation() {}, preventDefault: () => assert.fail('native menu blocked') });
    }
    bindTitleToBody(title, body);
    assert.ok(title.classList.has('memos-iphone-input') && body.classList.has('memos-iphone-input'));
    assert.equal(send(body, 'paste', {}).defaultPrevented, false);
    title.setSelectionRange(1, 2);
    const data = '新\r\n内容';
    const event = send(title, type, { inputType: 'insertFromPaste', data, clipboardData: { getData: () => data } });
    assert.ok(event.defaultPrevented);
    assert.equal(title.value, '前新');
    assert.equal(body.value, '内容后\n原文');
    assert.ok(body.focused);
  }
});

test('iPhone paste handles files or items once and leaves rich text alone', () => {
  const { iphonePasteImages } = load('src/components/MobileEditing.ts', { obsidian: {} });
  const file = { size: 42, type: 'image/png' };
  const data = { files: [file], items: [{ kind: 'file', getAsFile: () => file }], getData: () => '' };
  assert.deepEqual(iphonePasteImages(data), [file]);
  assert.deepEqual(iphonePasteImages({ ...data, files: [] }), [file]);
  assert.deepEqual(iphonePasteImages({ ...data, getData: () => 'text' }), []);
  assert.deepEqual(iphonePasteImages(null), []);
});

test('Android, iPad and desktop emulation do not use iPhone editing', () => {
  for (const Platform of [{ isAndroidApp: true, isPhone: true }, { isIosApp: true, isTablet: true }, { isDesktopApp: true, isMobile: true }]) {
    const env = { obsidian: { Platform } };
    const { bindTitleToBody } = load('src/components/TitleBodyInput.ts', env);
    const title = new Control('old');
    bindTitleToBody(title, new Control(''));
    assert.equal(send(title, 'beforeinput', { inputType: 'insertFromPaste', data: 'a\nb' }).defaultPrevented, false);
    assert.equal(title.value, 'old');
  }
});

test('Android text editing menu opens as a WeChat-style vertical popover below the caret bar', async () => {
  let nativeMenuOpened = false;
  class Menu {
    addItem() {}
    onHide() {}
    showAtMouseEvent() { nativeMenuOpened = true; }
  }
  const createdButtons = [];
  let menuNode;
  const makeNode = (tag, cls = '') => {
    const node = Object.assign(new EventTarget(), {
      tagName: tag.toUpperCase(),
      cls,
      style: {},
      offsetWidth: 152,
      offsetHeight: 124,
      offsetLeft: 24,
      offsetTop: 8,
      classList: { add() {}, remove() {} },
      setCssStyles(styles) { Object.assign(this.style, styles); },
      createDiv(opts) {
        const child = makeNode('div', opts?.cls ?? '');
        if (child.cls.includes('memos-floating-menu')) menuNode = child;
        return child;
      },
      createSpan() { return makeNode('span'); },
      createEl(childTag, opts) {
        const child = makeNode(childTag, opts?.cls ?? '');
        if (opts?.text) child.text = opts.text;
        if (childTag === 'button') createdButtons.push(child);
        return child;
      },
      contains: () => false,
      remove() { this.removed = true; },
    });
    return node;
  };
  const doc = Object.assign(new EventTarget(), {
    body: makeNode('body'),
  });
  const win = Object.assign(new EventTarget(), {
    innerWidth: 390,
    innerHeight: 844,
    setTimeout() { return 1; },
    getComputedStyle: () => ({ lineHeight: '20px', fontSize: '15px', borderLeftWidth: '1px', borderTopWidth: '1px', wordBreak: 'normal' }),
    Capacitor: {
      isPluginAvailable: () => true,
      Plugins: { Clipboard: { read: async () => ({ value: '来自手机剪贴板' }), write: async () => {} } },
    },
  });
  doc.defaultView = win;

  const { openTextEditingMenu } = load('src/components/TextEditingMenu.ts', {
    obsidian: { Menu, Platform: { isMobile: true, isAndroidApp: true }, setIcon() {}, Notice: class {} },
    window: win,
  });
  const input = Object.assign(new Control('abc'), {
    tagName: 'TEXTAREA',
    ownerDocument: doc,
    isConnected: true,
    scrollLeft: 0,
    scrollTop: 0,
    classList: { add() {}, remove() {} },
    getBoundingClientRect: () => ({ left: 10, right: 360, top: 200, bottom: 320, width: 350, height: 120 }),
    setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end); },
  });
  input.setSelectionRange(3, 3);
  openTextEditingMenu(input, { preventDefault() {}, stopPropagation() {}, clientX: 50, clientY: 220 });
  assert.equal(nativeMenuOpened, false);
  assert.match(menuNode.cls, /is-column/);
  assert.ok(parseInt(menuNode.style.top, 10) > 220);
  assert.equal(createdButtons.length, 1);
  send(createdButtons[0], 'click', {});
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(input.value, 'abc来自手机剪贴板');
});

test('Global search sidebar renders only matched notebooks with match counts and matching items', () => {
  const { MemosView } = load('src/views/MemosView.ts', { obsidian: {
    ItemView: class {}, Modal: class {}, FuzzySuggestModal: class {}, PluginSettingTab: class {}, setIcon() {},
  } });
  const makeNode = (cls = '', text = '') => {
    const node = Object.assign(new EventTarget(), {
      cls, text, children: [], dataset: {},
      empty() { this.children = []; },
      toggleClass() {},
      hasClass: () => false,
      createDiv(opts = {}) { const c = makeNode(opts.cls, opts.text); this.children.push(c); return c; },
      createSpan(opts = {}) { const c = makeNode(opts.cls, opts.text); this.children.push(c); return c; },
      createEl(tag, opts = {}) { const c = makeNode(opts.cls, opts.text); c.tag = tag; this.children.push(c); return c; },
    });
    return node;
  };
  const notebookList = makeNode('list');
  const view = {
    mobileNotebookList: notebookList,
    activeNotebookId: 'default',
    expandedNotebookId: 'default',
    searchQuery: '关键词',
    showTrash: false,
    selectedPath: 'b.md',
    searchCollapsedNotebookIds: new Set(),
    allMemos: [],
    memos: [
      { file: { path: 'b.md' }, notebookId: 'work', content: '工作关键词', modified: new Date(), pinned: false, frontmatter: {} },
    ],
    plugin: {
      settings: {
        memoNotebooks: [
          { id: 'default', name: '备忘录', private: false },
          { id: 'work', name: '工作', private: false },
        ],
      },
    },
    registerDomEvent() {},
    sidebarOrder: (items) => items,
    renderNotebookContents: MemosView.prototype.renderNotebookContents,
  };
  MemosView.prototype.renderMobileLibrary.call(view);
  assert.equal(notebookList.children.length, 1);
  const row = notebookList.children[0];
  assert.match(row.cls, /is-search-match/);
  const itemBtn = row.children[0];
  assert.equal(itemBtn.children.find(c => c.cls.includes('item-name')).text, '工作');
  assert.equal(itemBtn.children.find(c => c.cls.includes('match-count')).text, '1');
});

test('Trashed memos from deleted notebooks do not recreate placeholder synced notebooks', async () => {
  const { default: ObsidianMemosPlugin } = load('src/main.ts', {
    obsidian: { Plugin: class {}, PluginSettingTab: class {}, ItemView: class {}, Modal: class {}, FuzzySuggestModal: class {}, Notice: class {}, Platform: { isDesktop: true }, normalizePath: (p) => p },
  });
  const plugin = Object.create(ObsidianMemosPlugin.prototype);
  plugin.settings = {
    memoFolder: 'Memos',
    activeMemoNotebookId: 'default',
    notebooksUpdatedAt: 100,
    memoNotebooks: [
      { id: 'default', name: '备忘录', private: false, pinned: false },
      { id: 'private', name: '私密备忘录', private: true, pinned: false },
    ],
  };
  plugin.repository = {
    readSyncedNotebooks: async () => ({ notebooks: plugin.settings.memoNotebooks, updatedAt: 100 }),
    writeSyncedNotebooks: async () => {},
  };
  plugin.saveSettings = async () => {};
  const changed = await ObsidianMemosPlugin.prototype.syncNotebooksFromVault.call(plugin, [
    { notebookId: 'deleted-book', trashedAt: new Date() },
    { notebookId: 'active-synced-book', trashedAt: undefined },
  ]);
  assert.equal(changed, true);
  assert.deepEqual(plugin.settings.memoNotebooks.map(b => b.id), ['default', 'private', 'active-synced-book']);
});

test('Mobile attachment long-press menu exposes Save to Gallery and Share for media and Share for files', () => {
  const menus = [];
  class Menu {
    constructor() { this.items = []; menus.push(this.items); }
    addItem(fn) {
      const entry = {
        setTitle(title) { this.title = title; return this; },
        setIcon(icon) { this.icon = icon; return this; },
        onClick(cb) { this.cb = cb; return this; },
      };
      fn(entry);
      this.items.push(entry);
    }
    showAtMouseEvent() {}
  }
  const { openAttachmentContextMenu } = load('src/components/MemoAttachmentList.ts', {
    obsidian: { Menu, Platform: { isMobile: true } },
  });
  const noop = () => {};
  openAttachmentContextMenu({}, { isMobile: true, isMedia: true, onSaveToGallery: noop, onShare: noop, onDownload: noop, onRemove: noop });
  openAttachmentContextMenu({}, { isMobile: true, isMedia: false, onSaveToGallery: noop, onShare: noop, onDownload: noop, onRemove: noop });
  openAttachmentContextMenu({}, { isMobile: false, isMedia: true, onSaveToGallery: noop, onShare: noop, onDownload: noop, onRemove: noop });
  assert.deepEqual(menus[0].map(i => i.title), ['保存到相册', '转发', '下载', '删除']);
  assert.deepEqual(menus[1].map(i => i.title), ['转发', '下载', '删除']);
  assert.deepEqual(menus[2].map(i => i.title), ['下载', '删除']);
  for (const isMobile of [true, false]) {
    let reset = false;
    openAttachmentContextMenu({}, { isMobile, isMedia: true, onResetVideo: () => { reset = true; }, onRemove: assert.fail });
    const action = menus.at(-1).find(i => i.title.includes('恢复为待接收'));
    action.cb();
    assert.ok(reset);
  }
});

test('Mobile gallery save writes Android DCIM without overwriting and share normalizes media filenames for MIME detection', async () => {
  const writes = [];
  const shares = [];
  const notices = [];
  const existing = new Set(['DCIM/MarkdownMemos/照片.jpg']);
  const plugins = {
    Filesystem: {
      stat: async ({ path: target }) => {
        if (!existing.has(target)) throw new Error('missing');
        return { type: 'file' };
      },
      writeFile: async (opts) => {
        writes.push(opts);
        return { uri: `file:///cache/${opts.path.split('/').pop()}` };
      },
    },
    Share: {
      share: async (opts) => { shares.push(opts); },
    },
  };
  const { saveMediaToGallery, shareBinaryFile } = load('src/services/FileExport.ts', {
    obsidian: {
      Platform: { isDesktop: false, isAndroidApp: true },
      Notice: class { constructor(msg) { notices.push(msg); } },
      arrayBufferToBase64: (data) => Buffer.from(data).toString('base64'),
    },
    window: { Capacitor: { Plugins: plugins } },
  });
  const bytes = Uint8Array.from([255, 216, 255, 224]).buffer;
  await saveMediaToGallery({}, bytes, '照片.JPG', 'image/jpeg');
  assert.equal(writes[0].directory, 'EXTERNAL_STORAGE');
  assert.equal(writes[0].path, 'DCIM/MarkdownMemos/照片 (1).jpg');
  assert.match(notices[0], /已保存到相册/);

  await shareBinaryFile({}, bytes, '微信图片 1.JPG', 'image/jpeg');
  assert.equal(writes[1].directory, 'CACHE');
  assert.match(writes[1].path, /\/media-\d+\.jpg$/);
  assert.equal(shares[0].dialogTitle, '转发');
  assert.match(shares[0].url, /\.jpg$/);
});

test('Mobile CSS fixes collapsed composer height and disables transparent mirror overlay for accurate IME cursor', async () => {
  const css = await readFile(path.join(__dirname, '..', 'styles.css'), 'utf8');
  assert.match(css, /\.obsidian-memos-view\.is-mobile \.obsidian-memos-composer__mirror[\s\S]*?display:\s*none/);
  assert.match(css, /\.obsidian-memos-view\.is-mobile textarea\.obsidian-memos-composer__input[\s\S]*?height:\s*70px;[\s\S]*?min-height:\s*70px;/);
  assert.match(css, /\.obsidian-memos-view\.is-mobile \.obsidian-memos-composer\.is-mobile-expanded textarea\.obsidian-memos-composer__input[\s\S]*?height:\s*104px;[\s\S]*?min-height:\s*104px;/);
});

test('WXbridge matches original links by token and excludes 20 MiB and smaller', () => {
  const { wxBridgeAttachments, originalThreshold } = load('src/services/WxBridgeOriginal.ts', { obsidian: {} });
  const tokens = ['a', 'b', 'c', 'd'].map(c => c.repeat(32));
  const rows = tokens.map((token, i) => ({ token, name: 'sample.png', mime: 'image/png', size: originalThreshold + i }));
  const meta = { source: 'wechat', wxbridgeDownloads: rows };
  const content = tokens.slice(0, 3).reverse().map(t => `sample · [下载](<http://bridge/files/${t}>)`).join('\n');
  assert.deepEqual(wxBridgeAttachments(meta, content).map(a => a.original.token), tokens.slice(1, 3));
});

test('Original reception shares a transfer, validates ranges, cleans partial data and reuses completed bytes', async () => {
  const size = 2 * 1024 * 1024 + 7;
  const files = new Map();
  const adapter = {
    exists: async p => files.has(p), mkdir: async p => files.set(p, 0),
    stat: async p => files.has(p) ? { size: files.get(p) } : null,
    writeBinary: async (p, b) => files.set(p, b.byteLength),
    appendBinary: async (p, b) => files.set(p, files.get(p) + b.byteLength),
    remove: async p => files.delete(p),
    rename: async (p, q) => { files.set(q, files.get(p)); files.delete(p); },
  };
  let broken = true, count = 0;
  const { OriginalTransfers } = load('src/services/WxBridgeOriginal.ts', { obsidian: {
    requireApiVersion: () => true,
    async requestUrl({ headers }) {
      count++;
      const [, start, end] = /bytes=(\d+)-(\d+)/.exec(headers.Range).map(Number);
      return { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${size}` },
        arrayBuffer: new ArrayBuffer(end - start + 1 - Number(broken && start > 0)) };
    },
  } });
  const transfers = new OriginalTransfers();
  const attachment = { path: '.wxbridge-originals/test.bin', size, original: { url: 'http://bridge/files/test' } };
  await assert.rejects(transfers.receive(adapter, attachment), /分段接收失败/);
  assert.equal(files.has(attachment.path), false);
  assert.equal(files.has(attachment.path + '.part'), false);
  broken = false;
  const progress = [];
  const job = transfers.receive(adapter, attachment, value => progress.push(value));
  assert.equal(transfers.receive(adapter, attachment), job);
  await job;
  assert.deepEqual(progress, [0, 49, 99, 100, -1]);
  assert.equal(files.get(attachment.path), size);
  await transfers.receive(adapter, attachment);
  assert.equal(count, 5);
});

test('A small archived WXbridge video remains playable while its cover, preview and original stay distinct', () => {
  const { wxBridgeAttachments } = load('src/services/WxBridgeOriginal.ts', { obsidian: {} });
  const token = 'c'.repeat(32);
  const url = `http://bridge/files/${token}`;
  const body = `![视频封面](<_attachments/cover-test.jpg>)\n\n**▶ 视频** · sample.mp4 · [播放压缩版](<http://bridge/preview/${token}>) · [下载原视频](<${url}>)`;
  const meta = { source: 'wechat', wxbridgeDownloads: [{ name: 'sample.mp4', mime: 'video/mp4', size: 6348164, token }] };
  const [video] = wxBridgeAttachments(meta, body);
  assert.equal(video.original.url, url);
  assert.equal(video.mime, 'video/mp4');
  assert.equal(video.size, 6348164);
});

test('Android excludes existing Memos media folders without touching gallery or previously saved videos', async () => {
  const platform = { isAndroidApp: true };
  const { excludeFromAndroidGallery } = load('src/services/AndroidGallery.ts', { obsidian: { Platform: platform } });
  const paths = new Set(['Memos/_attachments', '.wxbridge-originals', 'DCIM/MarkdownMemos']);
  const writes = [];
  const adapter = { exists: async p => paths.has(p), write: async (p, data) => { assert.equal(data, ''); paths.add(p); writes.push(p); } };
  for (const folder of ['Memos/_attachments', '.wxbridge-originals', 'Memos/_attachments', '/', '../DCIM', 'missing']) await excludeFromAndroidGallery(adapter, folder);
  platform.isAndroidApp = false;
  paths.add('desktop');
  await excludeFromAndroidGallery(adapter, 'desktop');
  assert.deepEqual(writes, ['Memos/_attachments/.nomedia', '.wxbridge-originals/.nomedia']);
});

test('Mobile WXbridge reading view displays the archive title and joins transcript segments', () => {
  const { mobileVideoNote } = load('src/components/MobileVideoNote.ts', { obsidian: {} });
  const memo = { source: 'wechat', frontmatter: {}, attachments: [{ name: 'test.mp4', mime: 'video/mp4', original: {} }],
    content: '复制打开抖音 https://v.douyin.com/example\n#微信\n\n<!-- wxbridge-media:id:start -->\n## 海缸 #海星\n视频已归档。\n<!-- wxbridge-media:id:end -->\n\n![视频封面](<_attachments/c.jpg>)\n\n**▶ 视频** · test.mp4 · [下载原视频](<http://bridge/files/example>)\n\n<!-- wxbridge-media:two:start -->\n### 转写 · Whisper\n[00:00:00] 今天晴天\n[00:00:02] 去看海。\n<!-- wxbridge-media:two:end -->\n\n手写备注' };
  const view = mobileVideoNote(memo);
  assert.equal(view.title, '海缸 #海星');
  assert.equal(view.cover, '_attachments/c.jpg');
  assert.equal(view.body, '今天晴天，去看海。\n\n手写备注');
  assert.equal(mobileVideoNote({ ...memo, source: 'other' }), undefined);
  const modern = mobileVideoNote({ ...memo, frontmatter: { wxbridgeVideos: [{}] }, content: '新标题\n\n![[video.mp4|320]]\n\n<!-- wxbridge-transcript:start -->\n[00:01] 开始\n[00:02] 结束\n<!-- wxbridge-transcript:end -->' });
  assert.equal(modern.body, '![[video.mp4|320]]\n\n开始，结束。');
});

test('Uploaded, linked and cached WXbridge videos use the same mobile playback controls', async () => {
  const platform = { isMobileApp: true, isMobile: true };
  const overrides = { obsidian: { Platform: platform, FuzzySuggestModal: class {}, Modal: class {} } };
  const { MemoAttachmentList } = load('src/components/MemoAttachmentList.ts', overrides);
  const { MemoComposer } = load('src/components/MemoComposer.ts', overrides);
  class El extends EventTarget {
    constructor(tag, opts = {}) { super(); this.tag = tag; this.attrs = { ...opts.attr }; this.children = []; }
    createEl(tag, opts) { const el = new El(tag, opts); this.children.push(el); return el; }
    createDiv(opts) { return this.createEl('div', opts); }
    createSpan(opts) { return this.createEl('span', opts); }
    empty() { this.children = []; }
    addClass() {} toggleClass() {}
    setAttr(key, value) { this.attrs[key] = value; }
    async play() { this.paused = false; this.dispatchEvent(new Event('play')); }
    pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
    removeAttribute(key) { delete this.attrs[key]; }
  }
  let opens = 0;
  const svc = { getResourceUrl: a => a.original ? undefined : 'vault://video',
    mobileVideoUrl: async () => 'cached://video', originals: { observe() {} }, openAttachment: () => opens++ };
  const list = new MemoAttachmentList({ registerDomEvent: (el, event, fn) => el.addEventListener(event, fn), register() {} }, svc, async () => {});
  const verifyPlayer = (host, src) => {
    const [item] = host.children;
    assert.equal(item.children.length, 2);
    assert.equal(item.attrs.title, undefined);
    assert.equal(item.children[0].tag, 'video');
    assert.deepEqual(item.children[0].attrs, { src, controls: '', playsinline: '', preload: 'auto' });
    const [player, toggle] = item.children;
    player.paused = true;
    assert.equal(toggle.attrs['aria-label'], '播放');
    toggle.dispatchEvent(new Event('click'));
    assert.equal(player.paused, false);
    assert.equal(toggle.attrs['aria-label'], '暂停');
    toggle.dispatchEvent(new Event('click'));
    assert.equal(player.paused, true);
    assert.equal(toggle.attrs['aria-label'], '播放');
    item.dispatchEvent(new Event('click'));
    assert.equal(opens, 0);
  };
  for (const original of [undefined, { token: 'abc' }]) {
    const host = new El('div');
    list.renderAttachment(host, { name: 'clip.mp4', mime: original ? 'video/mp4' : 'application/octet-stream', path: 'clip.mp4', original });
    await Promise.resolve();
    verifyPlayer(host, original ? 'cached://video' : 'vault://video');
  }
  for (const kind of ['external', 'vault']) {
    const pendingHost = new El('div');
    MemoComposer.prototype.renderPendingAttachments.call({ pendingHost, attachmentService: svc,
      pendingAttachments: [{ kind, name: 'clip.mp4', file: { path: 'clip.mp4' }, mime: 'video/mp4', previewUrl: 'blob:video' }],
      openPendingAttachment() { opens++; } });
    verifyPlayer(pendingHost, kind === 'external' ? 'blob:video' : 'vault://video');
  }
  platform.isMobileApp = false;
  const host = new El('div');
  list.renderAttachment(host, { path: 'clip.mp4', name: 'clip.mp4', mime: 'video/mp4' });
  assert.equal(host.children[0].children[0].attrs.muted, 'true');
  host.children[0].dispatchEvent(new Event('click'));
  assert.equal(opens, 1);
  const desktop = new El('div');
  list.renderAttachment(desktop, { path: 'clip.mp4', name: 'clip.mp4', mime: 'video/mp4' }, undefined, true);
  assert.deepEqual(desktop.children[0].children.map(el => el.tag), ['video']);
});

test('WXbridge pending and received videos replace only their generated embeds', () => {
  const { bridgeVideos, withoutBridgeEmbed } = load('src/services/WxBridgeVideo.ts', { obsidian: {} });
  const token = 'a'.repeat(32), path = 'Memos/_attachments/v.mp4';
  const [v] = bridgeVideos({ source: 'wechat', wxbridgeVideos: [{ token, path, poster: 'YWJj', duration: 41 }] });
  assert.equal(v.poster, 'data:image/jpeg;base64,YWJj');
  for (const embed of ['![[Memos/_attachments/v.mp4|320]]',
    '<iframe title="原位播放视频" src="http://unreachable.local/card/' + token + '#poster=abc"></iframe>',
    '<!-- wxbridge-video:' + token + ' -->\n<img alt="视频封面" src="data:image/jpeg;base64,YWJj">']) {
    assert.equal(withoutBridgeEmbed('说明\n' + embed + '\n![[other.mp4]]', v), '说明\n![[other.mp4]]');
  }
  assert.deepEqual(bridgeVideos({ source: 'wechat', wxbridgeVideos: [{ token, path: '../private.mp4' }] }), []);
});

test('out-of-order vault sync assembles verified video bytes without gallery writes or a bridge connection', async () => {
  const { createHash } = require('node:crypto');
  const { BridgeVideoFiles, requestBridgeVideo } = load('src/services/WxBridgeVideo.ts',
    { obsidian: { requireApiVersion: () => true, Platform: { isAndroidApp: true } } });
  const data = new Map(), path = 'Memos/_attachments/original-video-test.mp4', token = 'c'.repeat(32);
  const adapter = {
    stat: async p => data.has(p) ? { size: data.get(p).length, type: 'file' } : null,
    exists: async p => data.has(p), mkdir: async p => data.set(p, Buffer.alloc(0)),
    write: async (p, s) => data.set(p, Buffer.from(s)),
    writeBinary: async (p, b) => data.set(p, Buffer.from(b)),
    appendBinary: async (p, b) => data.set(p, Buffer.concat([data.get(p), Buffer.from(b)])),
    readBinary: async p => Uint8Array.from(data.get(p)).buffer,
    rename: async (a, b) => { data.set(b, data.get(a)); data.delete(a); }, remove: async p => data.delete(p),
  };
  await requestBridgeVideo(adapter, 'Memos', token);
  assert(data.has('Memos/_wxbridge_requests/' + token + '.md'));
  const chunks = ['abc', 'def'].map(s => Buffer.from(s));
  const parts = chunks.map(c => createHash('sha256').update(c).digest('hex'));
  const files = new BridgeVideoFiles(), video = { token, path, parts, size: 6 };
  const put = (i, value) => data.set(path + '.parts/' + parts[i] + '.bin', value);
  const progress = [];
  const sample = v => files.localPath(adapter, v, p => progress.push(p));
  assert.equal(await sample(video), undefined);
  data.set(path, Buffer.from('ab'));
  assert.equal(await sample({ ...video, parts: undefined }), undefined);
  put(1, chunks[1]);
  assert.equal(await sample(video), undefined);
  assert.deepEqual(progress, [0, 33, 50]);
  put(0, Buffer.from('xyz'));
  await assert.rejects(sample(video), /校验失败/);
  assert.equal(progress.at(-1), 99);
  put(0, chunks[0]);
  const results = await Promise.all([files.localPath(adapter, video), files.localPath(adapter, video)]);
  assert.equal(results[0], results[1]);
  assert.equal(data.get(results[0]).toString(), 'abcdef');
  assert(data.has('.wxbridge-originals/.nomedia'));
  assert.equal(await files.clearCache(adapter, video), 6);
  assert(!data.has(results[0]));
  assert(data.has(path));
  assert.equal(await files.localPath(adapter, video), results[0]);
  assert.equal(data.get(results[0]).toString(), 'abcdef');
  await assert.rejects(files.clearCache(adapter, { ...video, token: '../other' }), /无效/);
  assert(![...data.keys()].some(p => /DCIM|Pictures|Movies|assembling/.test(p)));
});

test('The cover switches from the receive arrow to a byte-based sector and then to an inline player', async () => {
  let nextCheck;
  const mocks = { obsidian: { Notice: class { hide() {} }, Modal: class {}, FuzzySuggestModal: class {} }, window: { setTimeout: fn => { nextCheck = fn; } } };
  const { MemoCard } = load('src/components/MemoCard.ts', mocks);
  const { BridgeVideoFiles } = load('src/services/WxBridgeVideo.ts', mocks);
  class Element extends EventTarget {
    constructor(opts = {}) {
      super();
      this.children = [];
      this.attrs = { ...opts.attr };
      this.text = opts.text;
      this.classes = new Set([opts.cls]);
      this.style = { setProperty(k, v) { this[k] = v; } };
    }
    createEl(tag, opts) { const el = new Element(opts); el.tag = tag; this.children.push(el); return el; }
    createSpan(opts) { return this.createEl('span', opts); }
    setText(text) { this.text = text; }
    setAttr(k, v) { this.attrs[k] = v; }
    addClass(c) { this.classes.add(c); }
    hasClass(c) { return this.classes.has(c); }
    contains(el) { return this.children.includes(el); }
    empty() { this.children = []; }
  }
  let bytes = 0, playback;
  const paths = new Set(), states = new Map();
  const adapter = { exists: async path => paths.has(path), mkdir: async path => paths.add(path),
    write: async path => paths.add(path), stat: async p => bytes && !p.startsWith('.') ? { type: 'file', size: bytes } : null };
  const service = { localVideos: { reset: async () => 80 }, bridgeFiles: new BridgeVideoFiles(), requestPlayback: token => { playback = token; }, consumePlaybackRequest: () => false };
  const card = { options: { attachmentService: service }, app: { vault: { adapter } }, memo: { file: { parent: { path: 'Memos' } }, attachments: [] } };
  const video = { token: 'd'.repeat(32), path: '', size: 80 };
  const host = new Element();
  host.isConnected = true;
  host.querySelector = () => null;
  let reset;
  card.app.loadLocalStorage = key => states.get(key);
  card.app.saveLocalStorage = (key, value) => states.set(key, value);
  card.renderBridgeVideo = MemoCard.prototype.renderBridgeVideo;
  const list = { renderAttachment: (host, a, poster, inline, options) => {
    reset = options.onResetVideo;
    host.createEl('video', { attr: { src: a.localPath } });
  } };
  const render = () => MemoCard.prototype.renderBridgeVideo.call(card, host, list, video);
  await render();
  const [button] = host.children;
  assert.equal(button.children[0].text, '↓');
  button.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(playback, video.token);
  assert.equal(button.children[0].text, '0%');
  assert.match(button.children[1].text, /已接收 0 B/);
  const session = { path: 'Memos/_attachments/original-video-' + video.token + '.mp4', chunks: new Map([[0, new ArrayBuffer(16)]]) };
  card.app.plugins = { plugins: { 'fast-note-sync': { fileDownloadSessions: new Map([['id', session]]) } } };
  nextCheck();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.children[0].text, '20%');
  session.chunks.set(1, new ArrayBuffer(24));
  nextCheck();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.children[0].text, '50%');
  assert.equal(button.children[1].text, '已接收 40 B / 80 B');
  video.size = undefined;
  nextCheck();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.children[1].text, '已接收 40 B');
  session.size = 80;
  nextCheck();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.children[0].text, '50%');
  card.app.plugins = undefined;
  paths.add('Memos/_attachments');
  adapter.list = async () => ({ files: ['Memos/_attachments/original-video-' + video.token + '.mp4'], folders: [] });
  bytes = 12;
  video.size = undefined;
  nextCheck();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.children[1].text, '已接收 12 B');
  video.size = 80;
  host.empty();
  video.path = 'Memos/_attachments/demo.mp4';
  bytes = 20;
  await render();
  assert.equal(host.children.length, 1);
  const [icon] = host.children[0].children;
  assert.equal(icon.style['--received'], '25%');
  bytes = 48;
  nextCheck();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(icon.text, '60%');
  assert.equal(icon.style['--received'], '60%');
  bytes = video.size;
  nextCheck();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(host.children.map(el => el.tag), ['video']);
  assert.equal(host.children[0].attrs.src, video.path);
  reset();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.children[0].children[0].text, '↓');
  host.empty();
  await render();
  assert.equal(host.children[0].children[0].text, '↓');
  host.children[0].dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.children[0].attrs.src, video.path);
});

function feedFixture(mobile = false) {
  const env = { obsidian: { ItemView: class {}, Modal: class {}, FuzzySuggestModal: class {}, PluginSettingTab: class {} },
    window: { requestAnimationFrame: fn => fn() } };
  const { MemosView } = load('src/views/MemosView.ts', env);
  const { MemoCard } = load('src/components/MemoCard.ts', env);
  const host = {
    children: [], scrollTop: 0, clears: 0, renders: 0, destroyed: [],
    ownerDocument: { createElement: () => ({ children: [], remove() { this.isConnected = false; } }) },
    after(node) { assert.ok(node.hidden); node.isConnected = true; },
    empty() { this.clears++; this.children = []; this.scrollTop = 0; },
    getBoundingClientRect: () => ({ top: 0 }),
    insertBefore(item, at) {
      item.remove();
      this.children.splice(at ? this.children.indexOf(at) : this.children.length, 0, item);
    },
  };
  const view = new MemosView({}, { settings: { activeMemoNotebookId: 'default' } });
  Object.assign(view, {
    isMobileLayout: () => mobile, detailContentEl: { querySelector: () => host },
    memos: ['a','b','c','d','e','f'].map(path => ({ file: { path }, content: path, notebookId: 'default' })),
    updateLayoutState() {}, updateSelectedFeedItem() {}, scrollSelectedIntoView() { this.scrolls = (this.scrolls || 0) + 1; },
    createFeedEntry(target, memo, notebookName) {
      const item = {
        dataset: { memoPath: memo.file.path },
        getBoundingClientRect() {
          const top = host.children.indexOf(this) * 100 - host.scrollTop;
          return { top, bottom: top + 100 };
        },
        remove() { const i = host.children.indexOf(this); if (i >= 0) host.children.splice(i, 1); },
        toggleClass(name, selected) { this.selected = selected; },
      };
      target.children.push(item);
      const card = {
        memo, options: { notebookName }, article: { hasClass: () => false },
        canReuse: MemoCard.prototype.canReuse,
        async render() { assert.ok(target === host || target.isConnected); host.renders++; },
        destroy() { host.destroyed.push(memo.file.path); },
      };
      return { item, card };
    },
  });
  return { host, view };
}

test('Desktop move/delete and vault echoes retain surviving nodes and the visible reading position', async () => {
  const { view, host } = feedFixture();
  await view.renderDetail(0);
  const [a,b,c,d,e,f] = host.children;
  view.selectMemo(view.memos[2]);
  host.scrollTop = 225;
  view.memos = view.memos.filter(m => m.file.path !== 'a');
  await view.renderDetail(0);
  assert.equal(c.getBoundingClientRect().top, -25);
  assert.equal(host.scrollTop, 125);
  view.memos = view.memos.filter(m => m.file.path !== 'd');
  await view.renderDetail(0);
  view.memos = view.memos.map(m => ({ ...m }));
  await view.renderDetail(0);
  assert.deepEqual(host.children, [b,c,e,f]);
  assert.equal(host.scrollTop, 125);
  assert.equal(host.renders, 6);
  assert.equal(host.clears, 1);
  assert.deepEqual(host.destroyed, ['a','d']);
  assert.equal(view.scrolls, 1);
  assert.ok(c.selected);
});

test('Desktop search replaces only a moved memo and accepts an external edit', async () => {
  const { view, host } = feedFixture();
  view.searchQuery = 'match';
  view.plugin.settings.memoNotebooks = [{ id: 'default', name: 'A' }, { id: 'work', name: 'B' }];
  await view.renderDetail(0);
  const first = host.children[0];
  const moved = { ...view.memos[2], notebookId: 'work' };
  view.memos = [moved, ...view.memos.filter(m => m.file !== moved.file)];
  await view.renderDetail(0);
  assert.equal(view.detailCards[0].options.notebookName, 'B');
  assert.equal(host.children[1], first);
  view.memos[0] = { ...moved, content: 'changed elsewhere' };
  await view.renderDetail(0);
  assert.equal(view.detailCards[0].memo.content, 'changed elsewhere');
  assert.equal(host.renders, 8);
  assert.equal(host.clears, 1);
});

test('Superseded desktop render discards staged updates without clearing the live feed', async () => {
  const { view, host } = feedFixture();
  await view.renderDetail(0);
  const original = host.children[0];
  view.memos[0] = { ...view.memos[0], content: 'obsolete' };
  const pending = view.renderDetail(0);
  view.refreshSequence++;
  await pending;
  assert.equal(host.children[0], original);
  assert.deepEqual(host.destroyed, ['a']);
});

test('Mobile refresh still uses the full mobile rendering path', async () => {
  const { view, host } = feedFixture(true);
  await view.renderDetail(0);
  view.memos.shift();
  await view.renderDetail(0);
  assert.equal(host.clears, 2);
  assert.equal(host.renders, 11);
});

test('Windows refreshes cached cards when synced image data arrives', () => {
  const Platform = { isWin: true };
  const { MemoCard } = load('src/components/MemoCard.ts', { obsidian: { Platform, Modal: class {}, FuzzySuggestModal: class {} } });
  const memo = { file: {}, attachments: [{ path: 'a.jpg', name: 'a.jpg', mime: 'image/jpeg' }] };
  let file = null;
  const card = Object.assign(Object.create(MemoCard.prototype), {
    memo, options: {}, article: { hasClass: () => false }, app: { vault: { getFileByPath: () => file } }
  });
  card.imageState = card.windowsImageState();
  assert.ok(card.canReuse(memo));
  file = { path: 'a.jpg', stat: { size: 0, mtime: 1 } };
  assert.equal(card.canReuse(memo), false);
  card.imageState = card.windowsImageState();
  file.stat.size = 42;
  assert.equal(card.canReuse(memo), false);
  Platform.isWin = false;
  assert.ok(card.canReuse(memo));
});

test('Memo gallery cycles from the clicked image on all platforms and targets current mobile actions', async () => {
  for (const os of ['isWin', 'isMacOS', 'isIosApp', 'isAndroidApp']) {
    const isMobile = os.endsWith('App');
    const buttons = [], actions = [], calls = [];
    let img, title;
    class TFile {}
    class Modal {
      modalEl = { addClass() {} };
      contentEl = {
        createDiv() { return this; },
        createEl(tag, options) {
          const el = Object.assign(new EventTarget(), options.attr);
          if (tag === 'img') img = el;
          else buttons.push(el);
          return el;
        }
      };
      setTitle(value) { title = value; }
      open() {}
    }
    class Menu {
      addItem(fn) { fn(this); }
      setTitle() { return this; }
      setIcon() { return this; }
      onClick(fn) { actions.push(fn); }
      showAtMouseEvent() {}
    }
    const { AttachmentService } = load('src/services/AttachmentService.ts', { obsidian: {
      Platform: { [os]: true, isMobile }, Modal, Menu, TFile, FuzzySuggestModal: class {}, setIcon() {}
    } });
    const app = { vault: { getAbstractFileByPath: path => Object.assign(new TFile(), { name: path, path }), getResourcePath: file => file.path } };
    const service = new AttachmentService(app, {}, () => ({}));
    service.saveAttachmentToGallery = a => calls.push(a.name);
    service.shareAttachment = a => calls.push(a.name);
    const items = ['a.jpg', 'b.pdf', 'c.png', 'd.jpg'].map(name => ({ name, path: name, mime: 'application/octet-stream' }));
    await service.openAttachment(items[2], items);
    assert.equal(title, 'c.png');
    assert.equal(buttons.length, 2);
    send(buttons[0], 'click');
    assert.equal(img.src, 'a.jpg');
    send(buttons[0], 'click');
    assert.equal(title, 'd.jpg');
    if (isMobile) {
      send(img, 'contextmenu');
      actions.forEach(fn => fn());
      assert.deepEqual(calls, ['d.jpg', 'd.jpg']);
    }
    send(buttons[1], 'click');
    assert.equal(img.alt, 'a.jpg');
    buttons.length = 0;
    await service.openAttachment(items[0]);
    assert.equal(buttons.length, 0);
  }
});

test('Pending video counts only its own visible chunks without double-counting a parallel file', async () => {
  const { pendingVideoBytes } = load('src/services/WxBridgeVideo.ts', { obsidian: {} });
  const token = 'f'.repeat(32), folder = 'Memos/_attachments';
  const file = folder + '/original-video-' + token + '.mp4', parts = file + '.parts';
  const adapter = {
    exists: async () => true,
    list: async dir => dir === folder ? { files: [file + '.tmp', file], folders: [file.replace(token, 'e'.repeat(32)) + '.parts', parts] }
      : { files: ['a'.repeat(64) + '.bin', 'b'.repeat(64) + '.bin', 'ignore.tmp'].map(name => dir + '/' + name) },
    stat: async p => ({ size: p === file ? 6 : p.startsWith(parts + '/') ? 4 : 999 })
  };
  assert.equal(await pendingVideoBytes(adapter, folder, token), 8);
});

test('Legacy video reset only removes the matching private cache file', async () => {
  const { OriginalTransfers } = load('src/services/WxBridgeOriginal.ts', { obsidian: {} });
  const service = new OriginalTransfers(), token = 'c'.repeat(32), removed = [];
  const adapter = { exists: async () => true, remove: async p => removed.push(p) };
  const item = { original: { token }, mime: 'video/mp4', path: '.wxbridge-originals/' + token + '.mp4' };
  await assert.rejects(service.clearVideo(adapter, { ...item, path: 'Memos/_attachments/movie.mp4' }));
  await service.clearVideo(adapter, item);
  assert.deepEqual(removed, [item.path]);
});

test('Video eviction checks Fast Note Sync, isolates delayed deletes and restores only one private copy', async () => {
  const token = 'b'.repeat(32), folder = 'Memos/_attachments', path = folder + '/original-video-' + token + '.mp4';
  const chunks = ['abc', 'def'].map(value => Buffer.from(value));
  const parts = chunks.map(data => require('node:crypto').createHash('sha256').update(data).digest('hex'));
  const names = parts.map(hash => path + '.parts/' + hash + '.bin');
  const cache = '.wxbridge-originals/' + token + '.mp4';
  const video = { token, path, parts, size: 6 };
  const remote = new Map(names.map((p, i) => [p, chunks[i]]));
  const data = new Map([...remote, [path, Buffer.from('abcdef')], [cache, Buffer.from('abcdef')],
    ['.stignore', Buffer.from('/existing\n')], ['.stfolder', Buffer.alloc(0)], [path + '.parts/notes.md', Buffer.from('keep')]]);
  const timers = [], guarded = new Set(), removed = [], states = new Map();
  const client = {
    settings: { api: 'https://sync.example', apiToken: 'example', vault: 'demo', syncEnabled: true, syncUpdateDelay: 250 },
    isIgnoredFile: p => guarded.has(p), addIgnoredFile: p => guarded.add(p), removeIgnoredFile: p => guarded.delete(p),
    fileHashManager: { removeFileHash: p => removed.push(p) },
  };
  const stat = p => data.has(p) ? { type: 'file', size: data.get(p).length, mtime: 1 } : null;
  const adapter = {
    stat: async p => stat(p), exists: async p => data.has(p), read: async p => data.get(p).toString(),
    mkdir: async p => data.set(p, Buffer.alloc(0)), write: async (p, s) => data.set(p, Buffer.from(s)),
    writeBinary: async (p, b) => data.set(p, Buffer.from(b)), readBinary: async p => Uint8Array.from(data.get(p)).buffer,
    appendBinary: async (p, b) => data.set(p, Buffer.concat([data.get(p), Buffer.from(b)])),
    rename: async (a, b) => { data.set(b, data.get(a)); data.delete(a); }, remove: async p => data.delete(p),
  };
  const app = { plugins: { plugins: { 'fast-note-sync': client } },
    saveLocalStorage: (k, v) => states.set(k, v), loadLocalStorage: k => states.get(k),
    vault: { adapter, getFileByPath: p => ({ path: p, stat: stat(p) }), delete: async file => {
      assert.ok(guarded.has(file.path));
      assert.ok(data.get('.stignore').toString().includes('/' + path + '.parts\n'));
      data.delete(file.path);
    } } };
  const env = { window: { setTimeout: (fn, ms) => { if (ms === 3000) return fn(); assert.ok(ms > 3250 - 1); timers.push(fn); } },
    obsidian: { requireApiVersion: () => true, requestUrl: async ({ url }) => {
      const parsed = new URL(url), p = parsed.searchParams.get('path');
      if (!remote.has(p)) return { status: 404 };
      return { status: 200, json: { data: { path: p, size: remote.get(p).length } }, arrayBuffer: Uint8Array.from(remote.get(p)).buffer };
    } } };
  const { LocalVideoStorage } = load('src/services/LocalVideoStorage.ts', env);
  const denied = load('src/services/LocalVideoStorage.ts', { obsidian: { requestUrl: async () => ({
    status: 200, json: { code: 315, message: 'Auth token Scope restricted' },
  }) } });
  const { BridgeVideoFiles } = load('src/services/WxBridgeVideo.ts', env);
  const files = new BridgeVideoFiles(), storage = new LocalVideoStorage(app, files);
  await assert.rejects(storage.offload({ ...video, path: folder + '/other.mp4' }, [folder]));
  const restricted = new denied.LocalVideoStorage(app, files);
  assert.match(await restricted.reset(video, [folder]), /权限不足/);
  assert.ok(!data.has(cache) && data.has(path) && names.every(p => data.has(p)));
  data.set(cache, Buffer.from('abcdef'));
  assert.equal(states.size, 0);
  remote.delete(names[1]);
  await assert.rejects(storage.offload(video, [folder]));
  assert.ok(data.has(path) && data.has(cache) && data.has(names[0]) && data.has(names[1]));
  remote.set(names[1], chunks[1]);
  assert.equal(await storage.offload(video, [folder]), 18);
  assert.deepEqual(removed, [path, ...names]);
  assert.ok(removed.every(p => guarded.has(p) && !data.has(p)));
  assert.ok(!data.has(cache) && data.has(path + '.parts/notes.md'));
  assert.ok(data.get('.stignore').toString().endsWith('/existing\n'));
  timers.forEach(fn => fn());
  assert.equal(guarded.size, 0);
  remote.set(names[1], Buffer.from('bad'));
  await assert.rejects(storage.restore(video, () => {}), /校验/);
  assert.ok(!data.has(cache) && !data.has(cache + '.assembling'));
  remote.set(names[1], chunks[1]);
  const progress = [];
  assert.equal(await storage.restore(video, (_, bytes) => progress.push(bytes)), cache);
  assert.deepEqual(progress, [3, 6]);
  assert.equal(data.get(cache).toString(), 'abcdef');
  assert.ok(removed.every(p => !data.has(p)));
  assert.equal(await storage.offload(video, [folder]), 6);
  assert.equal(remote.size, 2);
  const single = { ...video, parts: undefined };
  data.set(path, Buffer.from('abcdef'));
  remote.set(path, Buffer.from('abcdef'));
  assert.equal(await storage.offload(single, [folder]), 6);
  assert.equal(await storage.restore(single, () => {}), cache);
  assert.equal(await files.localPath(adapter, single), cache);
});

test('Editing preserves the feed or reading scroll and matches repeated text near the tap', () => {
  const { preserveEditPosition, sourceOffset } = load('src/components/EditorSizing.ts');
  const source = '**相同文本**\n' + '内容'.repeat(100) + '\n**相同文本**';
  assert.equal(sourceOffset(source, '相同文本', 2, .98), source.lastIndexOf('相同文本') + 2);
  assert.equal(sourceOffset(source, '相同文本', 2, .02), 4);
  for (const reading of [true, false]) {
    const feed = { scrollTop: 1534 };
    const article = { closest: () => feed, hasClass: () => reading, scrollTop: 630 };
    const scroll = reading ? article : feed;
    let frame;
    const apply = preserveEditPosition(article, source);
    const input = new Control(source);
    Object.assign(input, { isConnected: true, focus: opts => { assert.ok(opts.preventScroll); scroll.scrollTop = 0; },
      ownerDocument: { defaultView: { requestAnimationFrame: fn => { frame = fn; } } } });
    scroll.scrollTop = 0;
    apply(input);
    assert.equal(scroll.scrollTop, reading ? 630 : 1534);
    scroll.scrollTop = 0;
    frame();
    assert.equal(scroll.scrollTop, reading ? 630 : 1534);
  }
});

test('Fast Note Sync desktop staging counts actual chunks before publication without duplicating completed parts', async () => {
  const { videoDownloads } = load('src/services/LocalVideoStorage.ts', { obsidian: {} });
  const { BridgeVideoFiles } = load('src/services/WxBridgeVideo.ts', { obsidian: {} });
  const video = { path: 'Memos/clip.mp4', size: 100, parts: ['a'.repeat(64), 'b'.repeat(64)] };
  const [a, b] = video.parts.map(h => video.path + '.parts/' + h + '.bin');
  const sizes = new Map([[a, 50], ['tmp/0.bin', 7], ['tmp/2.bin', 3]]);
  const adapter = { stat: async p => sizes.has(p) ? { type: 'file', size: sizes.get(p) } : null };
  const sessions = new Map([
    [1, { path: a, chunks: new Map([[0, new ArrayBuffer(50)]]) }],
    [2, { path: b, tempDir: 'tmp', downloadedChunks: new Set([0, 2]) }],
    [3, { path: video.path, size: 100, chunks: new Map([[0, new ArrayBuffer(20)]]) }],
  ]);
  const app = { vault: { adapter }, plugins: { plugins: { 'fast-note-sync': { fileDownloadSessions: sessions } } } };
  const active = await videoDownloads(app, video, []);
  assert.equal(active.total, 100);
  assert.equal(active.bytes.get(b), 10);
  const progress = [];
  await new BridgeVideoFiles().localPath(adapter, { ...video, token: 'a'.repeat(32) }, (p, n) => progress.push([p, n]), active.bytes);
  assert.deepEqual(progress, [[60, 60]]);
});
