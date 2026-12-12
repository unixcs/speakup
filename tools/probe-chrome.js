// probe-chrome.js · 实测 applyChrome 三个原生部件 API 的 fail/success 回调（实锤导航栏/tabBar 白底根因）
const automator = require('miniprogram-automator')
automator
  .connect({ wsEndpoint: 'ws://127.0.0.1:9421' })
  .then(async (mini) => {
    const r = await mini.evaluate(
      () =>
        new Promise((resolve) => {
          const out = {}
          // 1) 现状参数：frontColor 传单词 'white'（theme.js ink 主题的写法）
          wx.setNavigationBarColor({
            frontColor: 'white',
            backgroundColor: '#101512',
            success: () => {
              out.nav_word = 'OK'
            },
            fail: (e) => {
              out.nav_word = e && e.errMsg
            }
          })
          // 2) 合法参数：frontColor 用 '#ffffff'
          wx.setNavigationBarColor({
            frontColor: '#ffffff',
            backgroundColor: '#101512',
            success: () => {
              out.nav_hex = 'OK'
            },
            fail: (e) => {
              out.nav_hex = e && e.errMsg
            }
          })
          // 3) tabBar 换肤（ink 参数）
          wx.setTabBarStyle({
            color: '#7E8C85',
            selectedColor: '#86C0A6',
            backgroundColor: '#101512',
            borderStyle: 'white',
            success: () => {
              out.tab = 'OK'
            },
            fail: (e) => {
              out.tab = e && e.errMsg
            }
          })
          setTimeout(() => resolve(JSON.stringify(out)), 2000)
        })
    )
    console.log('PROBE ' + r)
    await mini.disconnect()
  })
  .catch((e) => {
    console.error('ERR ' + e.message)
    process.exit(1)
  })
