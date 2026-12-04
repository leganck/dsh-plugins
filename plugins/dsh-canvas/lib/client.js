window.__ModuleLoader__.load({
  id: 'dsh-canvas',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const CanvasFrame = React.createContext(null)
    const inject = ['slots', 'sidebarRight', 'sidebarRightTabs']

    function apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement('style')
        style.textContent = CSS
        document.head.append(style)
        return () => style.remove()
      }, 'dsh-canvas: styles')
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: 'dsh-canvas',
        kind: 'dsh-canvas',
        priority: 'extension',
        title: () => '画板',
        keepMounted: true,
        guide: [{ id: 'open', order: 40, title: () => '画板', description: () => '多个画布时先选择，再打开' }],
      }), 'dsh-canvas: tab type')
      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab',
        key: 'dsh-canvas',
        inject: sessionId => ({ sessionId: String(sessionId ?? '') }),
      }, CanvasPage)), 'dsh-canvas: pane')
      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab.title', key: 'dsh-canvas',
      }, CanvasTitle)), 'dsh-canvas: title')
      ctx.effect(() => {
        let stop = false
        let opened = -1
        const reveal = () => fetch('/plugins/dsh-canvas/api/active').then(response => response.json()).then(body => {
          if (stop || !body.path || body.error || body.revision === opened) return
          ctx.sidebarRight.openTab('dsh-canvas')
          opened = body.revision
        }).catch(() => {})
        reveal()
        const timer = setInterval(reveal, 1000)
        return () => { stop = true; clearInterval(timer) }
      }, 'dsh-canvas: reveal')
    }

    const titleListeners = new Set()
    let canvasTitle = '画板'
    function publishTitle(value) {
      canvasTitle = value || '画板'
      titleListeners.forEach(listener => listener(canvasTitle))
    }

    function CanvasTitle() {
      const [title, setTitle] = React.useState(canvasTitle)
      React.useEffect(() => {
        setTitle(canvasTitle)
        titleListeners.add(setTitle)
        return () => titleListeners.delete(setTitle)
      }, [])
      return title
    }

    function CanvasPage(props) {
      const [sessionId, setSessionId] = React.useState(String(props?.sessionId ?? ''))
      const [data, setData] = React.useState({ items: [], tree: null, error: '', active: '' })
      const [state, setState] = React.useState({})
      const [chosen, setChosen] = React.useState(null)
      const frameRef = React.useRef(null)
      const [theme, setTheme] = React.useState(() => {
        try { return sessionStorage.getItem('dsh-canvas-theme') || 'dark' } catch { return 'dark' }
      })
      const seen = React.useRef('')
      React.useEffect(() => {
        let stop = false
        const load = () => fetch('/plugins/dsh-canvas/api/session?id=' + encodeURIComponent(sessionId)).then(response => response.json()).then(body => {
          if (stop) return
          if (!sessionId && body.sessionId) setSessionId(body.sessionId)
          setData(body)
          const mark = (body.active ?? '') + ':' + (body.itemRevision ?? 0)
          if (mark !== seen.current) {
            seen.current = mark
            setState(findState(body.tree))
          }
        }).catch(error => { if (!stop) setData({ items: [], tree: null, error: error.message, active: '' }) })
        load()
        const timer = setInterval(load, 2000)
        return () => { stop = true; clearInterval(timer) }
      }, [sessionId])
      const dispatch = action => {
        if (!Array.isArray(action)) return
        setState(current => reduce({ ...findState(data.tree), ...current }, action))
      }
      const select = path => fetch('/plugins/dsh-canvas/api/session', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: data.sessionId || sessionId, path }),
      }).then(response => response.json()).then(body => {
        seen.current = (body.active ?? '') + ':' + (body.itemRevision ?? 0)
        setData(body)
        setState(findState(body.tree))
      }).catch(() => {})
      const items = data.items ?? []
      const many = items.length > 1
      const openPath = many ? chosen : (items[0]?.path || '')
      const showCanvas = Boolean(openPath && data.active === openPath && data.tree)
      const current = items.find(item => item.path === openPath)
      React.useEffect(() => { publishTitle(showCanvas ? current?.title : '画板') }, [showCanvas, current?.title])
      const toggleTheme = () => setTheme(value => {
        const next = value === 'dark' ? 'light' : 'dark'
        try { sessionStorage.setItem('dsh-canvas-theme', next) } catch { /* 主题只留在这次页面里 */ }
        return next
      })
      const viewState = { ...findState(showCanvas ? data.tree : null), ...state }
      return h('div', { className: 'dsh-canvas', 'data-theme': theme, ref: frameRef }, h(CanvasFrame.Provider, { value: frameRef },
        h('div', { className: 'dsh-canvas-bar' },
          h('strong', null, showCanvas ? (current?.title || '画板') : '选择画布'),
          h('span', { className: 'dsh-canvas-bar-actions' },
            showCanvas && many ? h('button', { type: 'button', className: 'dsh-canvas-btn ghost', onPointerDown: event => event.stopPropagation(), onClick: event => { event.preventDefault(); event.stopPropagation(); setChosen(null) } }, '全部画布') : null,
            h('button', { type: 'button', className: 'dsh-canvas-btn', onPointerDown: event => event.stopPropagation(), onClick: event => { event.preventDefault(); event.stopPropagation(); toggleTheme() } }, theme === 'dark' ? '浅色' : '深色'))),
        data.error ? h('p', { className: 'dsh-canvas-error' }, data.error) : null,
        showCanvas ? h(NodeView, { node: data.tree, state: viewState, dispatch }) : h('div', { className: 'dsh-canvas-picker' },
          items.length ? items.map(item => h('button', {
            type: 'button', key: item.path, className: 'dsh-canvas-pick', title: item.path,
            onPointerDown: event => event.stopPropagation(),
            onClick: event => { event.preventDefault(); event.stopPropagation(); setChosen(item.path); select(item.path) },
          }, h('strong', null, item.title || item.path), h('span', null, (item.shared ? '共享 · ' : '') + item.path.split(/[/\\]/).pop()))) : h('p', { className: 'dsh-canvas-text secondary' }, '当前会话还没有画布。'))))
    }

    function DialogOverlay({ style, children }) {
      const frame = React.useContext(CanvasFrame)
      const [box, setBox] = React.useState(null)
      React.useLayoutEffect(() => {
        const root = frame?.current
        if (!root) return undefined
        const update = () => {
          const rect = root.getBoundingClientRect()
          setBox({ top: rect.top, left: rect.left, width: rect.width, height: rect.height })
        }
        update()
        const observer = new ResizeObserver(update)
        observer.observe(root)
        window.addEventListener('resize', update)
        return () => { observer.disconnect(); window.removeEventListener('resize', update) }
      }, [frame])
      if (!box) return null
      return h('div', {
        className: 'dsh-canvas-dialog',
        style: { top: box.top, left: box.left, width: box.width, height: box.height },
        onPointerDown: event => event.stopPropagation(),
      }, h('div', { className: 'dsh-canvas-dialog-mask' }, h('section', { className: 'dsh-canvas-dialog-panel', style: controlStyle(style) }, children)))
    }

    function NodeView({ node, state, dispatch }) {
      if (!node) return null
      if (node.type === 'text') return node.value
      if (node.type === 'State') return null
      if (node.type === 'When' && state[node.props.state] !== node.props.equals) return null
      const children = (node.children ?? []).map((child, index) => h(NodeView, { key: index, node: child, state, dispatch }))
      if (node.type === 'When') return h(React.Fragment, null, children)
      const props = node.props ?? {}
      if (node.type === 'Stack' || node.type === 'Row' || node.type === 'Grid') {
        return h('div', { className: 'dsh-canvas-' + node.type.toLowerCase(), style: layoutStyle(props) }, children)
      }
      if (node.type === 'H1' || node.type === 'H2' || node.type === 'H3') return h(node.type.toLowerCase(), null, children)
      if (node.type === 'Text') return h('p', { className: 'dsh-canvas-text ' + (props.tone || '') + (props.size === 'small' ? ' small' : '') }, children)
      if (node.type === 'Card') return h('section', { className: 'dsh-canvas-card' }, props.id ? h('button', { type: 'button', className: 'dsh-canvas-cite', onClick: () => navigator.clipboard.writeText('[画板 ' + props.id + ']') }, '复制引用') : null, children)
      if (node.type === 'CardHeader') return h('header', { className: 'dsh-canvas-card-header' }, children)
      if (node.type === 'CardBody') return h('div', { className: 'dsh-canvas-card-body' }, children)
      if (node.type === 'Callout') return h('div', { className: 'dsh-canvas-callout' }, children)
      if (node.type === 'Divider') return h('hr', { className: 'dsh-canvas-divider' })
      if (node.type === 'Dialog') return h(DialogOverlay, { style: props.style }, children)
      if (node.type === 'Button') {
        const action = props.onClick
        const pressed = Array.isArray(action) && action[0] === 'set' && state[action[1]] === action[2]
        return h('button', {
          type: 'button',
          className: 'dsh-canvas-btn ' + (props.variant || 'secondary') + (pressed ? ' is-on' : ''),
          onPointerDown: event => event.stopPropagation(),
          onClick: event => { event.preventDefault(); event.stopPropagation(); dispatch(action) },
        }, children)
      }
      if (node.type === 'TextInput' || node.type === 'DateInput' || node.type === 'Select') {
        const options = Array.isArray(props.options) && props.options.length ? props.options : [props.value || props.placeholder || '请选择']
        const control = h(node.type === 'Select' ? 'select' : 'input', {
          className: 'dsh-canvas-control',
          type: node.type === 'DateInput' ? 'date' : node.type === 'TextInput' ? 'text' : undefined,
          value: state[props.state] ?? props.value ?? '',
          placeholder: props.placeholder,
          style: controlStyle(props.style),
          onPointerDown: event => event.stopPropagation(),
          onChange: event => props.onChange && dispatch([props.onChange[0], props.onChange[1], event.target.value]),
        }, node.type === 'Select' ? options.map(option => h('option', { key: String(option), value: String(option) }, String(option))) : null)
        if (!props.label) return control
        return h('div', { className: 'dsh-canvas-field' }, h('span', null, props.label), control)
      }
      if (node.type === 'Checkbox' || node.type === 'Toggle') return h('label', { className: 'dsh-canvas-check' }, h('input', { type: 'checkbox', checked: Boolean(state[props.state]), onChange: () => props.onChange && dispatch(props.onChange) }), props.label)
      if (node.type === 'Pill') return h('span', { className: 'dsh-canvas-pill ' + (props.tone || '') + (props.active ? ' active' : '') }, children)
      if (node.type === 'Table') return h(TableView, { props, state, dispatch })
      return null
    }

    function TableView({ props, state, dispatch }) {
      const rows = filterRows(props.rows ?? [], props, state)
      return h('table', null,
        h('thead', null, h('tr', null, (props.headers ?? []).map(header => h('th', { key: header, onClick: () => props.sortState && dispatch(['set', props.sortState, header]) }, header)))),
        h('tbody', null, rows.map((row, index) => h('tr', { key: index }, row.map((cell, cellIndex) => h('td', { key: cellIndex }, cell && cell.type ? h(NodeView, { node: cell, state, dispatch }) : String(cell)))))))
    }

    function findState(node) {
      if (!node || node.type === 'text') return {}
      if (node.type === 'State') return node.props.initial ?? {}
      return (node.children ?? []).reduce((result, child) => ({ ...result, ...findState(child) }), {})
    }
    function reduce(state, action) {
      const next = { ...state }
      const [name, key, value] = action
      if (name === 'set') next[key] = value
      else if (name === 'toggle') next[key] = !state[key]
      else if (name === 'push') next[key] = [...(state[key] ?? []), value]
      else if (name === 'pop') next[key] = (state[key] ?? []).slice(0, -1)
      else if (name === 'reset' && key === 'filters') {
        next.keyword = ''
        next.store = ''
        next.status = '全部'
        next.holder = '全部'
        next.agent = '全部'
      } else if (name === 'reset') delete next[key]
      return next
    }
    function cellText(cell) {
      if (cell == null || cell === false) return ''
      if (typeof cell !== 'object') return String(cell)
      if (cell.type === 'text') return cell.value || ''
      return (cell.children || []).map(cellText).join('')
    }
    function filterRows(rows, props, state) {
      return rows.filter(row => (props.filters ?? []).every(filter => {
        const cell = cellText(row[filter.column])
        const value = String(state[filter.state] ?? '')
        if (!value || value === '全部' || value === '请选择') return true
        return filter.match === 'contains' ? cell.includes(value) : cell === value
      }))
    }
    function controlStyle(style) {
      if (!style) return undefined
      const next = { ...style }
      for (const key of ['width', 'minHeight', 'marginTop']) if (typeof next[key] === 'number') next[key] = next[key] + 'px'
      return next
    }
    function layoutStyle(props) {
      const style = { ...(props.style ?? {}) }
      if (props.gap != null) style.gap = props.gap + 'px'
      if (props.align) style.alignItems = props.align
      if (props.justify) style.justifyContent = props.justify === 'end' ? 'flex-end' : props.justify
      if (props.wrap) style.flexWrap = 'wrap'
      if (props.columns != null) style.gridTemplateColumns = typeof props.columns === 'number' ? `repeat(auto-fit,minmax(${Math.max(180, Math.floor(720 / props.columns))}px,1fr))` : props.columns
      return style
    }
    const CSS = `.dsh-canvas{--canvas-text:#f0f0f0;--canvas-text-2:rgba(240,240,240,.74);--canvas-text-3:rgba(240,240,240,.6);--canvas-text-4:rgba(240,240,240,.36);--canvas-bg:#181818;--canvas-elevated:#202020;--canvas-fill:rgba(240,240,240,.06);--canvas-stroke:rgba(240,240,240,.2);--canvas-stroke-2:rgba(240,240,240,.12);--canvas-accent:#7cacf8;--canvas-on-accent:#141414;--canvas-ok:#3dbe8b;--canvas-warn:#e39b63;height:100%;overflow:auto;box-sizing:border-box;padding:16px 18px 28px;color:var(--canvas-text);background:var(--canvas-bg);font:14px/20px "Segoe UI","Microsoft YaHei",sans-serif}
.dsh-canvas[data-theme="light"]{--canvas-text:#141414;--canvas-text-2:rgba(20,20,20,.74);--canvas-text-3:rgba(20,20,20,.6);--canvas-text-4:rgba(20,20,20,.36);--canvas-bg:#fcfcfc;--canvas-elevated:#fff;--canvas-fill:rgba(20,20,20,.06);--canvas-stroke:rgba(20,20,20,.2);--canvas-stroke-2:rgba(20,20,20,.12);--canvas-accent:#1d4f91;--canvas-on-accent:#f0f0f0;--canvas-ok:#1f8a65;--canvas-warn:#c06028}
.dsh-canvas *{box-sizing:border-box}
.dsh-canvas h1,.dsh-canvas h2,.dsh-canvas h3,.dsh-canvas p{margin:0;color:var(--canvas-text)}
.dsh-canvas h1{font-size:24px;line-height:30px;font-weight:590}
.dsh-canvas h2{font-size:18px;line-height:24px;font-weight:590}
.dsh-canvas h3{font-size:16px;line-height:22px;font-weight:590}
.dsh-canvas-text.secondary,.dsh-canvas-error{color:var(--canvas-text-2)}
.dsh-canvas-text.tertiary{color:var(--canvas-text-3)}
.dsh-canvas-text.small,.dsh-canvas-error{font-size:12px;line-height:16px}
.dsh-canvas-bar{display:flex;align-items:center;gap:8px;margin-bottom:16px}
.dsh-canvas-bar strong{font-size:13px}
.dsh-canvas-bar-actions{margin-left:auto;display:flex;gap:6px}
.dsh-canvas-picker{display:flex;flex-direction:column;gap:8px}
.dsh-canvas-pick{display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;padding:10px 12px;text-align:left;cursor:pointer;color:var(--canvas-text);background:var(--canvas-elevated);border:1px solid var(--canvas-stroke-2);border-radius:8px}
.dsh-canvas-pick span{color:var(--canvas-text-3);font-size:12px}
.dsh-canvas-stack{display:flex;flex-direction:column}.dsh-canvas-row{display:flex;flex-wrap:wrap;align-items:center;min-width:0}.dsh-canvas-row>.dsh-canvas-text{flex:none;white-space:nowrap}.dsh-canvas-grid{display:grid}
.dsh-canvas-card{position:relative;background:var(--canvas-elevated);border:1px solid var(--canvas-stroke-2);border-radius:8px;color:var(--canvas-text)}
.dsh-canvas-card-header{min-height:28px;display:flex;align-items:center;padding:6px 12px;color:var(--canvas-text-2);font-size:12px}
.dsh-canvas-card-body{padding:12px;display:flex;flex-direction:column;gap:14px}
.dsh-canvas-callout{padding:8px 10px;background:var(--canvas-fill);border-left:2px solid var(--canvas-accent);color:var(--canvas-text-2)}
.dsh-canvas-divider{border:0;border-top:1px solid var(--canvas-stroke-2);margin:0}
.dsh-canvas-field{display:flex;align-items:center;gap:8px;min-width:0}
.dsh-canvas-field>span{width:64px;flex:none;text-align:right;color:var(--canvas-text-2)}
.dsh-canvas-control,.dsh-canvas-btn,.dsh-canvas-cite{font:inherit;color:var(--canvas-text);background:transparent;border:1px solid var(--canvas-stroke-2);border-radius:4px}
.dsh-canvas-control{height:28px;width:100%;min-width:0;padding:0 8px;background:transparent;color:var(--canvas-text);color-scheme:dark}
.dsh-canvas[data-theme="light"] .dsh-canvas-control{color-scheme:light}
.dsh-canvas-row>.dsh-canvas-control{width:160px;flex:none}
.dsh-canvas-control::placeholder{color:var(--canvas-text-4)}
.dsh-canvas-btn{height:24px;padding:0 10px;cursor:pointer;white-space:nowrap}
.dsh-canvas-btn.primary{background:var(--canvas-accent);border-color:var(--canvas-accent);color:var(--canvas-on-accent)}
.dsh-canvas-btn.ghost{border-color:transparent}
.dsh-canvas-btn.is-on{border-color:var(--canvas-accent);color:var(--canvas-accent)}
.dsh-canvas-btn.primary.is-on{color:var(--canvas-on-accent)}
.dsh-canvas-dialog{position:fixed;z-index:30}
.dsh-canvas-dialog-mask{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:rgba(0,0,0,.5)}
.dsh-canvas-dialog-panel{width:min(640px,100%);max-height:100%;overflow:auto;background:var(--canvas-elevated);border:1px solid var(--canvas-stroke-2);border-radius:8px;color:var(--canvas-text);box-shadow:0 16px 48px rgba(0,0,0,.35)}
.dsh-canvas table{width:100%;border-collapse:collapse}
.dsh-canvas td,.dsh-canvas th{padding:7px 8px;border-bottom:1px solid var(--canvas-stroke-2);text-align:left;font-weight:400;color:var(--canvas-text)}
.dsh-canvas th{color:var(--canvas-text-3);font-size:12px}
.dsh-canvas tr:last-child td{border-bottom:0}
.dsh-canvas-pill{display:inline-block;padding:0 6px;border-radius:999px;background:var(--canvas-fill);color:var(--canvas-text-2);font-size:12px;line-height:18px}
.dsh-canvas-pill.active{color:var(--canvas-accent);box-shadow:inset 0 0 0 1px var(--canvas-accent)}
.dsh-canvas-pill.success{color:var(--canvas-ok)}
.dsh-canvas-pill.warning{color:var(--canvas-warn)}
.dsh-canvas-cite{position:absolute;top:8px;right:8px;height:24px;padding:0 8px;cursor:pointer;background:var(--canvas-elevated)}
.dsh-canvas-check{display:flex;align-items:center;gap:8px}`
    return { inject, apply }
  },
})
