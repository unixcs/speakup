/**
 * dev-base-url.example.js · 模拟器联调后端地址模板
 *
 * 复制为 dev-base-url.js（已被 .gitignore 排除，不入库）并填入你的联调后端地址：
 *   cp utils/dev-base-url.example.js utils/dev-base-url.js
 *
 * 仅在「开发者工具模拟器 + develop 版本」且本文件存在时生效；
 * 真机/体验版/审核/正式一律走 utils/api.js 里的生产域名。
 */
module.exports = { BASE_URL: 'http://DELL-TAILSCALE-IP:8090' }
