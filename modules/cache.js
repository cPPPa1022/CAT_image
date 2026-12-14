// ── SillyImage Lab 图片缓存 ──
import { slLog } from './log.js';
import { settings, getSTHeaders, saveSettings, getSTContext } from './settings.js';

var imageCache = {};

export function imgCacheLoad() {
    try {
        var data = localStorage.getItem('slimg_cache');
        if (data) imageCache = JSON.parse(data);
    } catch (e) { imageCache = {}; }
}

export function imgCacheSet(prompt, url) {
    imageCache[prompt] = url;
    try { localStorage.setItem('slimg_cache', JSON.stringify(imageCache)); } catch (e) {}
}

export function imgCacheGet(prompt) {
    return imageCache[prompt];
}

// ── 图块精确缓存（用户方案：块标识 = 消息缓存key + 块序号 → 图片URL） ──
// 提示词内容相同不再互相覆盖；刷新/恢复按标识精确对应，零模糊匹配
export function imgCacheSetById(blockId, url) {
    if (!blockId) return;
    imageCache[blockId] = url;
    try { localStorage.setItem('slimg_cache', JSON.stringify(imageCache)); } catch (e) {}
}
export function imgCacheGetById(blockId) {
    return blockId ? imageCache[blockId] : undefined;
}

// 清全部图片缓存（内存 + localStorage）：index.js 部署清理使用（C2）
export function imgCacheClear() {
    imageCache = {};
    try { localStorage.removeItem('slimg_cache'); } catch (e) {}
}

// 清理旧 base64 缓存
export function cleanOldCache() {
    try {
        var changed = false;
        for (var key in imageCache) {
            if (imageCache[key].startsWith('data:') || imageCache[key].startsWith('//')) {
                delete imageCache[key];
                changed = true;
            }
        }
        if (changed) {
            localStorage.setItem('slimg_cache', JSON.stringify(imageCache));
            slLog('旧 base64 缓存已清理');
        }
    } catch (e) {}
}

// 上传图片到 ST 本地存储
// 取当前角色名作为上传子目录名：剔除路径非法字符并去首尾空白；为空则不传 ch_name（向后兼容）
function _uploadCharDirName() {
    try {
        var ctx = getSTContext();
        var charName = (ctx && ctx.characters && ctx.characters[ctx.characterId] && ctx.characters[ctx.characterId].data && ctx.characters[ctx.characterId].data.name) || '';
        var safe = String(charName).replace(/[\\/:*?"<>|]/g, '').trim();
        if (safe === '.' || safe === '..') return '';
        return safe;
    } catch (e) { return ''; }
}

export async function uploadImageToST(dataUrl) {
    var match = dataUrl.match(/^data:image\/(\w+);base64,(.+)$/);
    if (!match) throw new Error('无效的 Data URL');
    var format = match[1], raw = match[2];
    var filename = 'sl_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    var uploadBody = { image: raw, format: format, filename: filename };
    var chName = _uploadCharDirName();
    if (chName) uploadBody.ch_name = chName;
    var response = await fetch('/api/images/upload', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, getSTHeaders()),
        body: JSON.stringify(uploadBody)
    });
    if (!response.ok) { var text = await response.text(); throw new Error(text.slice(0, 200)); }
    var data = await response.json();
    if (!data.path) throw new Error('Upload 返回缺少 path');
    return data.path.startsWith('/') ? data.path : '/' + data.path;
}

imgCacheLoad();
cleanOldCache();
