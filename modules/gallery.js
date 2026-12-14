// ── SillyImage Lab v1.21 图库（产出图存档）──
// 目的：所有生成过的图都留一份独立账本，按【角色卡 × 聊天】归档。
//   · 删聊天 → 该聊天的图账、本地图片文件与 msgMap 里的图缓存一起清掉（级联）
//   · 用户可以逐张手动删或清空整场聊天（通过酒馆 /api/images/delete 同步删除本地图片文件）
//
// 为什么不再只靠 msgMap：
//   msgMap 是"消息 → 增强文本"的缓存，按 chatId_mesId_指纹 索引；
//   v1.22 起它已经搬进 IndexedDB（不再受 50 条上限约束），但"这张图属于哪场聊天"仍然只有图库知道。
//   图库是另一层账：不参与消息缓存的生命周期，删聊天时按聊天级联清理。

import { settings, saveSettings, getSTContext, getSTHeaders } from './settings.js';
import { getCharacterName, getChatId } from './pipeline/profile.js';
import { slLog } from './log.js';
import { imgStoreDeletePrefix, imgStoreDeleteKeys } from './imgstore.js';

function _char() {
    try { return getCharacterName() || ''; } catch (e) { return ''; }
}

// 从 /user/images/sl_xxx.png 或 /user/images/角色名/sl_xxx.png 之类地址里取文件名
export function galleryFileName(url) {
    try {
        var s = String(url || '').split('?')[0].split('#')[0];
        var i = s.lastIndexOf('/');
        var f = decodeURIComponent(i >= 0 ? s.slice(i + 1) : s);
        return /\.(png|jpe?g|webp|gif)$/i.test(f) ? f : '';
    } catch (e) { return ''; }
}

// 从图片 URL 提取酒馆相对路径（如 user/images/sl_xxx.png 或 user/images/角色名/sl_xxx.png）
function _toServerImagePath(url) {
    try {
        var s = String(url || '').trim();
        if (!s || /^data:/i.test(s)) return '';
        if (/^https?:\/\//i.test(s)) s = new URL(s).pathname;
        s = s.split('?')[0].split('#')[0].replace(/^\/+/, '');
        s = decodeURIComponent(s);
        return /^user\/images\//i.test(s) ? s : '';
    } catch (e) { return ''; }
}

// 调用酒馆后端 POST /api/images/delete 真正删除本地磁盘上的图片文件
async function _deleteServerImage(url) {
    var relPath = _toServerImagePath(url);
    if (!relPath || typeof fetch !== 'function') return { ok: false, skipped: true };
    try {
        var resp = await fetch('/api/images/delete', {
            method: 'POST',
            headers: Object.assign({ 'Content-Type': 'application/json' }, getSTHeaders()),
            body: JSON.stringify({ path: relPath })
        });
        if (resp.ok) {
            slLog('本地图片已删除: ' + relPath);
            return { ok: true, deleted: true };
        }
        if (resp.status === 404) {
            slLog('本地图片已不存在(404): ' + relPath);
            return { ok: true, deleted: false, notFound: true };
        }
        slLog('本地图片删除失败(' + resp.status + '): ' + relPath);
        return { ok: false, status: resp.status };
    } catch (e) {
        slLog('本地图片删除异常: ' + e.message);
        return { ok: false, error: e.message };
    }
}

// 写一条记录。meta: { kind: 'chat'|'portrait', scene, prompt, chatKey, charName }
export function galleryAdd(url, meta) {
    try {
        var file = galleryFileName(url);
        if (!file) return null;
        var charName = (meta && meta.charName) || _char();
        if (!charName) return null;
        var chatKey = (meta && meta.chatKey) || '';
        if (!chatKey) { try { chatKey = getChatId(); } catch (e) { chatKey = ''; } }
        if (!chatKey) return null;
        if (!settings.gallery) settings.gallery = {};
        if (!settings.gallery[charName]) settings.gallery[charName] = {};
        if (!settings.gallery[charName][chatKey]) settings.gallery[charName][chatKey] = {};
        var bag = settings.gallery[charName][chatKey];
        if (bag[file]) return bag[file];
        bag[file] = {
            ts: Date.now(),
            url: String(url),
            kind: (meta && meta.kind) || 'chat',
            scene: String((meta && meta.scene) || '').slice(0, 120)
        };
        saveSettings();
        slLog('图库记录: ' + file + '（' + bag[file].kind + '）');
        return bag[file];
    } catch (e) { slLog('图库记录失败: ' + e.message); return null; }
}

// 当前角色卡的全部图账 → [{ chatKey, label, current, items: [{file,url,ts,kind,scene}] }]（新的聊天在前）
export function galleryList() {
    try {
        var charName = _char();
        if (!charName || !settings.gallery || !settings.gallery[charName]) return [];
        var bag = settings.gallery[charName];
        var cur = '';
        try { cur = getChatId(); } catch (e) {}
        var out = [];
        for (var chatKey in bag) {
            var items = [], b = bag[chatKey] || {};
            for (var f in b) items.push(Object.assign({ file: f }, b[f]));
            if (!items.length) { delete bag[chatKey]; continue; }
            items.sort(function (a, c) { return (c.ts || 0) - (a.ts || 0); });
            out.push({
                chatKey: chatKey,
                current: chatKey === cur,
                label: chatKey === cur ? '当前聊天' : chatKey.replace(charName + '_', ''),
                newest: items[0].ts || 0,
                items: items
            });
        }
        out.sort(function (a, c) { return c.newest - a.newest; });
        return out;
    } catch (e) { return []; }
}

export function galleryCount() {
    try {
        var n = 0, list = galleryList();
        for (var i = 0; i < list.length; i++) n += list[i].items.length;
        return n;
    } catch (e) { return 0; }
}

// 手动删一张（同步删除酒馆本地图片文件 + 账本）
export async function galleryRemove(chatKey, file) {
    try {
        var charName = _char();
        var bag = settings.gallery && settings.gallery[charName];
        if (!bag || !bag[chatKey] || !bag[chatKey][file]) return { ok: false, fileDeleted: false };
        var item = bag[chatKey][file];
        var delRes = await _deleteServerImage(item && item.url ? item.url : ('/user/images/' + file));
        delete bag[chatKey][file];
        if (!Object.keys(bag[chatKey]).length) delete bag[chatKey];
        saveSettings();
        slLog('图库删除: ' + file + (delRes.deleted ? '（含本地文件）' : ''));
        return { ok: true, fileDeleted: !!delRes.deleted };
    } catch (e) { return { ok: false, fileDeleted: false }; }
}

// 按图片 URL 删除（聊天图卡「删图」复用）：找到图库记录则走 galleryRemove（记录 + 本地文件一起删）；
// 没有记录（旧缓存/外部图片）时也尝试删除酒馆本地文件，保证带子目录的路径也能命中。
export async function galleryRemoveByUrl(url, chatKey) {
    try {
        var file = galleryFileName(url);
        var charName = _char();
        var bag = settings.gallery && settings.gallery[charName];
        var foundKey = '';
        if (file && bag) {
            if (chatKey && bag[chatKey] && bag[chatKey][file]) {
                foundKey = chatKey;
            } else {
                for (var ck in bag) {
                    if (bag[ck] && bag[ck][file]) { foundKey = ck; break; }
                }
            }
        }
        if (foundKey) return await galleryRemove(foundKey, file);
        var target = url || (file ? '/user/images/' + file : '');
        var delRes = await _deleteServerImage(target);
        if (delRes && delRes.ok === false && !delRes.skipped) return { ok: false, fileDeleted: false };
        return { ok: true, fileDeleted: !!(delRes && delRes.deleted), notFound: !!(delRes && delRes.notFound), skipped: !!(delRes && delRes.skipped) };
    } catch (e) { return { ok: false, fileDeleted: false }; }
}

// 清空当前聊天的图账（同步删除该聊天下的所有本地图片文件）
export async function galleryClearChat(chatKey) {
    try {
        var charName = _char();
        var bag = settings.gallery && settings.gallery[charName];
        if (!bag) return { count: 0, fileDeleted: 0 };
        var key = chatKey || getChatId();
        var chatBag = bag[key];
        if (!chatBag) return { count: 0, fileDeleted: 0 };
        var files = Object.keys(chatBag);
        var fileDeleted = 0;
        for (var i = 0; i < files.length; i++) {
            var it = chatBag[files[i]];
            var r = await _deleteServerImage(it && it.url ? it.url : ('/user/images/' + files[i]));
            if (r.deleted) fileDeleted++;
        }
        delete bag[key];
        saveSettings();
        slLog('图库清空聊天: ' + key + '（记录 ' + files.length + ' / 本地文件 ' + fileDeleted + '）');
        return { count: files.length, fileDeleted: fileDeleted };
    } catch (e) { return { count: 0, fileDeleted: 0 }; }
}

// 归一化聊天名（与 getChatId 同规则）
function _normChatName(name) {
    return String(name || '').replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '');
}

// 拉当前角色卡的聊天文件列表（ST 接口，失败返回 null）
function _fetchChatNames() {
    try {
        if (typeof window === 'undefined' || typeof window.fetch !== 'function') return Promise.resolve(null);
        var ctx = getSTContext();
        var ch = (ctx.characters || {})[ctx.characterId];
        if (!ch || !ch.avatar) return Promise.resolve(null);
        var headers = (typeof window.getRequestHeaders === 'function')
            ? window.getRequestHeaders()
            : { 'Content-Type': 'application/json' };
        return window.fetch('/api/characters/chats', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({ avatar_url: ch.avatar, simple: true })
        }).then(function (r) { return r.ok ? r.json() : null; }).then(function (list) {
            if (!Array.isArray(list)) return null;
            return list.map(function (x) { return String((x && x.file_name) || '').replace(/\.jsonl$/i, ''); });
        }).catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
}

// 级联清理：聊天文件已经不在了 → 删它的图账 + 本地图片文件 + 该聊天的 msgMap 图片缓存
// 返回 { ok, removedChats, removedImages, removedFiles, removedCaches } ；拿不到聊天列表时 ok=false（本轮不动手）
export function galleryPrune() {
    return _fetchChatNames().then(async function (names) {
        if (!names) return { ok: false, removedChats: 0, removedImages: 0, removedFiles: 0, removedCaches: 0 };
        var charName = _char();
        if (!charName) return { ok: false, removedChats: 0, removedImages: 0, removedFiles: 0, removedCaches: 0 };
        var alive = {};
        for (var i = 0; i < names.length; i++) alive[charName + '_' + _normChatName(names[i])] = true;
        // 保险：当前聊天永远算活着（接口在 db 模式下可能给不出同名文件，不能把正在玩的这场删了）
        try { var _cur = getChatId(); if (_cur) alive[_cur] = true; } catch (eCur) {}
        var aliveKeys = Object.keys(alive);
        var removedChats = 0, removedImages = 0, removedFiles = 0, removedCaches = 0;
        var bag = (settings.gallery && settings.gallery[charName]) || {};
        var deadChats = [];
        for (var chatKey in bag) {
            if (alive[chatKey]) continue;
            var chatBag = bag[chatKey] || {};
            var files = Object.keys(chatBag);
            removedImages += files.length;
            for (var fi = 0; fi < files.length; fi++) {
                var it = chatBag[files[fi]];
                var delRes = await _deleteServerImage(it && it.url ? it.url : ('/user/images/' + files[fi]));
                if (delRes.deleted) removedFiles++;
            }
            deadChats.push(chatKey);
            delete bag[chatKey];
            removedChats++;
        }
        // 级联：msgMap（内存 + IndexedDB）里属于"已不存在的聊天"的图缓存
        var deadKeys = [];
        var mm = settings.msgMap || {};
        for (var k in mm) {
            if (k.indexOf(charName + '_') !== 0) continue;
            var live = false;
            for (var a = 0; a < aliveKeys.length; a++) {
                if (k.indexOf(aliveKeys[a] + '_') === 0) { live = true; break; }
            }
            if (!live) { deadKeys.push(k); removedCaches++; }
        }
        if (deadKeys.length) {
            try { imgStoreDeleteKeys(deadKeys); } catch (eDK) { slLog('图片仓清理跳过: ' + eDK.message); }
            for (var dk = 0; dk < deadKeys.length; dk++) delete mm[deadKeys[dk]];
        }
        // 图库里已经判定死亡的聊天，也按前缀把 IDB 里可能残留的条目清掉
        for (var dc = 0; dc < deadChats.length; dc++) {
            try { imgStoreDeletePrefix(deadChats[dc] + '_'); } catch (eDP) {}
        }
        saveSettings();
        slLog('图库级联清理: 聊天 ' + removedChats + ' 场 / 图 ' + removedImages + ' 张（本地删 ' + removedFiles + '） / 消息缓存 ' + removedCaches + ' 条');
        return { ok: true, removedChats: removedChats, removedImages: removedImages, removedFiles: removedFiles, removedCaches: removedCaches };
    });
}
