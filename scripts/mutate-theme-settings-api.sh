#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
# mutate-theme-settings-api.sh — 变异测试：verify-theme-settings-api.js 必须全部拦截
#
# 覆盖 11 个变异（对应 2026-10-22「app.switchTheme is not a function」事故族）：
#   M1  切主题改回 app.switchTheme（事故原样回归）
#   M2  自定义主题注册改回 app.registerCustomTheme（静默失效回归）
#   M3  删 app.js 的 setThemeMode（明暗模式 TypeError 回归）
#   M4  删 _applyTheme 里 themeModeClass 赋值（子包永远读到 undefined）
#   M5  删 _broadcastAppearance 的 themeModeClass 下发
#   M6  theme-dark 拼错（页面根视图类名契约破裂）
#   M7  删 resetToSeasonal 调用（季节主题按钮回退成无实现）
#   M8  setThemeMode 的 dark 分支返回 theme-light（逻辑错位）
#   M9  setThemeMode 强制 _setAppearance('light')（模式参数被吞）
#   M10 破坏 garden 份 themeManager 同源（三份漂移）
#   M11 registerCustomTheme 不再写 ThemeColors（注册形同虚设）
#
# 注意：miniprogram 源码在 .gitignore，不能用 git 还原 ⇒ 每个变异用 cp 备份/恢复。
# ═══════════════════════════════════════════════════════════════
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NODE="/c/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/node.exe"
GUARD="scripts/verify-theme-settings-api.js"
TS_JS="miniprogram/subpackages/huahua/user/themeSettings/themeSettings.js"
APP_JS="miniprogram/app.js"
TM_HUA="miniprogram/subpackages/huahua/utils/themeManager.js"
TM_GAR="miniprogram/subpackages/garden/utils/themeManager.js"

PASS=0; FAIL=0; TOTAL=0

mutate() {
  local name="$1" file="$2" cmd="$3" proof="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mts-bak"
  eval "$cmd" >/dev/null 2>&1
  if [ -n "$proof" ] && ! grep -q "$proof" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（proof 未找到）"
    cp "/tmp/mts-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mts-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mts-bak" "$file"; PASS=$((PASS+1))
  fi
}

mutateGone() {
  local name="$1" file="$2" cmd="$3" gone="$4"
  TOTAL=$((TOTAL+1))
  cp "$file" "/tmp/mts-bak"
  eval "$cmd" >/dev/null 2>&1
  if grep -q "$gone" "$file"; then
    echo "  [MUT-ERR] $name：变异未生效（目标仍存在）"
    cp "/tmp/mts-bak" "$file"; FAIL=$((FAIL+1)); return
  fi
  if "$NODE" "$GUARD" >/dev/null 2>&1; then
    echo "  [LEAK] $name：守卫未拦截（假绿！）"
    cp "/tmp/mts-bak" "$file"; FAIL=$((FAIL+1))
  else
    echo "  [OK]   $name：已拦截"
    cp "/tmp/mts-bak" "$file"; PASS=$((PASS+1))
  fi
}

echo "═══ mutate-theme-settings-api：11 个变异 ═══"

mutate "M1 切主题改回 app.switchTheme（事故原样）" "$TS_JS" \
  "sed -i 's|const result = ThemeManager.switchTheme(themeKey)|const result = app.switchTheme(themeKey)|' \"$TS_JS\"" \
  "app.switchTheme(themeKey)"

mutate "M2 自定义主题注册改回 app.registerCustomTheme" "$TS_JS" \
  "sed -i 's|ThemeManager.registerCustomTheme(themeKey, themeConfig)|app.registerCustomTheme(themeKey, themeConfig)|' \"$TS_JS\"" \
  "app.registerCustomTheme(themeKey, themeConfig)"

mutateGone "M3 删 app.js 的 setThemeMode" "$APP_JS" \
  "sed -i '/^  setThemeMode(mode) {/,/^  },/d' \"$APP_JS\"" \
  "setThemeMode(mode) {"

mutateGone "M4 删 _applyTheme 里 themeModeClass 赋值" "$APP_JS" \
  "sed -i '/globalData.themeModeClass = (mode === .light.)/d' \"$APP_JS\"" \
  "themeModeClass = (mode === 'light')"

mutateGone "M5 删广播里的 themeModeClass 下发" "$APP_JS" \
  "sed -i 's/, rootClass, themeModeClass })/, rootClass })/' \"$APP_JS\"" \
  "rootClass, themeModeClass }"

mutate "M6 theme-dark 拼错" "$APP_JS" \
  "sed -i \"s|(mode === 'dark') ? 'theme-dark'|(mode === 'dark') ? 'theme-darkk'|\" \"$APP_JS\"" \
  "theme-darkk"

mutateGone "M7 删 resetToSeasonal 调用" "$TS_JS" \
  "sed -i '/ThemeManager.resetToSeasonal()/d' \"$TS_JS\"" \
  "ThemeManager.resetToSeasonal()"

mutate "M8 dark 分支返回 theme-light" "$APP_JS" \
  "sed -i \"s|(mode === 'dark') ? 'theme-dark'|(mode === 'dark') ? 'theme-light'|\" \"$APP_JS\"" \
  "(mode === 'dark') ? 'theme-light'"

mutate "M9 setThemeMode 强制 light（吞掉参数）" "$APP_JS" \
  "sed -i 's|^    this._setAppearance(mode)$|    this._setAppearance(\x27light\x27)|' \"$APP_JS\"" \
  "_setAppearance('light')"

mutate "M10 破坏 garden 份同源" "$TM_GAR" \
  "printf '\n// drift-marker\n' >> \"$TM_GAR\"" \
  "drift-marker"

mutate "M11 registerCustomTheme 不写 ThemeColors" "$TM_HUA" \
  "sed -i 's|^    this.ThemeColors\\[themeKey\\] = {$|    const _unusedTheme = {|' \"$TM_HUA\"" \
  "const _unusedTheme = {"

echo ""
echo "═══ 结果：$PASS/$TOTAL 拦截，$FAIL 失败 ═══"
if "$NODE" "$GUARD" >/dev/null 2>&1; then
  echo "✅ 还原后守卫复跑 PASS"
else
  echo "❌ 还原后守卫复跑 FAIL（备份/恢复逻辑有 bug）"
  FAIL=$((FAIL+1))
fi
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
