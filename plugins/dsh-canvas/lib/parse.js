const COMPONENTS = new Set([
  'Stack', 'Row', 'Grid', 'H1', 'H2', 'H3', 'Text', 'Card', 'CardHeader',
  'CardBody', 'Divider', 'Table', 'Button', 'Select', 'TextInput', 'DateInput', 'Dialog', 'Checkbox',
  'Toggle', 'Pill', 'Callout', 'When', 'State',
])
const STYLE_KEYS = new Set(['marginTop', 'width', 'minHeight', 'flex'])
const ACTIONS = new Set(['set', 'toggle', 'push', 'pop', 'reset'])

export function parseCanvas(source) {
  const parser = new Parser(source)
  parser.skipSpace()
  const nodes = []
  while (!parser.done()) {
    nodes.push(parser.element())
    parser.skipSpace()
  }
  if (nodes.length !== 1) throw errorAt(source, parser.index, '画板必须只有一个根组件')
  return nodes[0]
}

class Parser {
  constructor(source) {
    this.source = source
    this.index = 0
  }

  done() { return this.index >= this.source.length }
  char() { return this.source[this.index] }

  skipSpace() {
    while (!this.done()) {
      if (/\s/.test(this.char())) this.index += 1
      else if (this.source.startsWith('{/*', this.index)) {
        const end = this.source.indexOf('*/}', this.index + 3)
        if (end < 0) throw errorAt(this.source, this.index, '注释没有结束')
        this.index = end + 3
      } else if (this.source.startsWith('//', this.index)) {
        const end = this.source.indexOf('\n', this.index)
        this.index = end < 0 ? this.source.length : end + 1
      } else break
    }
  }

  expect(value) {
    this.skipSpace()
    if (!this.source.startsWith(value, this.index)) throw errorAt(this.source, this.index, `这里需要 ${value}`)
    this.index += value.length
  }

  element() {
    const start = this.index
    this.expect('<')
    if (this.char() === '/') throw errorAt(this.source, start, '组件结束标签没有对应的开始标签')
    const type = this.identifier()
    if (!COMPONENTS.has(type)) throw errorAt(this.source, start, `不支持组件 ${type}`)
    const props = {}
    this.skipSpace()
    while (!this.done() && this.char() !== '>' && this.char() !== '/') {
      const key = this.identifier()
      this.expect('=')
      this.skipSpace()
      props[key] = key === 'style' ? this.style() : key === 'onClick' || key === 'onChange' ? this.action() : this.literal()
      this.skipSpace()
    }
    validateProps(type, props, this.source, start)
    if (this.char() === '/') {
      this.expect('/>')
      return { type, props, children: [] }
    }
    this.expect('>')
    const children = []
    while (true) {
      this.skipSpace()
      if (this.source.startsWith(`</${type}>`, this.index)) break
      if (this.done()) throw errorAt(this.source, start, `${type} 没有结束标签`)
      children.push(this.char() === '<' ? this.element() : this.text())
    }
    this.expect(`</${type}>`)
    return { type, props, children }
  }

  text() {
    const start = this.index
    while (!this.done() && this.char() !== '<') this.index += 1
    return { type: 'text', value: this.source.slice(start, this.index).replace(/\s+/g, ' ').trim() }
  }

  identifier() {
    this.skipSpace()
    const match = /^[A-Za-z][A-Za-z0-9]*/.exec(this.source.slice(this.index))
    if (!match) throw errorAt(this.source, this.index, '这里需要名称')
    this.index += match[0].length
    return match[0]
  }

  literal() {
    this.skipSpace()
    const start = this.index
    if (this.char() === '"' || this.char() === "'") return this.string(this.char())
    if (this.char() === '{') {
      this.index += 1
      this.skipSpace()
      const value = this.value()
      this.expect('}')
      return value
    }
    throw errorAt(this.source, start, '属性值只允许字面量')
  }

  value() {
    this.skipSpace()
    if (this.char() === '<') return this.element()
    if (this.char() === '{') return this.object()
    if (this.char() === '[') return this.array()
    if (this.char() === '"' || this.char() === "'") return this.string(this.char())
    if (this.source.startsWith('true', this.index)) { this.index += 4; return true }
    if (this.source.startsWith('false', this.index)) { this.index += 5; return false }
    if (this.source.startsWith('null', this.index)) { this.index += 4; return null }
    const number = /^-?\d+(?:\.\d+)?/.exec(this.source.slice(this.index))
    if (number) { this.index += number[0].length; return Number(number[0]) }
    throw errorAt(this.source, this.index, '这里只允许字面量，不能写变量或函数')
  }

  object() {
    this.expect('{')
    const value = {}
    this.skipSpace()
    while (this.char() !== '}') {
      const key = this.identifier()
      this.expect(':')
      value[key] = this.value()
      this.skipSpace()
      if (this.char() === ',') this.index += 1
      this.skipSpace()
    }
    this.expect('}')
    return value
  }

  array() {
    this.expect('[')
    const values = []
    this.skipSpace()
    while (this.char() !== ']') {
      values.push(this.value())
      this.skipSpace()
      if (this.char() === ',') this.index += 1
      this.skipSpace()
    }
    this.expect(']')
    return values
  }

  string(quote) {
    this.index += 1
    let value = ''
    while (!this.done() && this.char() !== quote) {
      if (this.char() === '\\') throw errorAt(this.source, this.index, '字符串不支持转义')
      value += this.char()
      this.index += 1
    }
    if (this.char() !== quote) throw errorAt(this.source, this.index, '字符串没有结束')
    this.index += 1
    return value
  }

  style() {
    this.expect('{')
    this.expect('{')
    const style = {}
    this.skipSpace()
    while (this.char() !== '}') {
      const key = this.identifier()
      if (!STYLE_KEYS.has(key)) throw errorAt(this.source, this.index, `style 不支持 ${key}`)
      this.expect(':')
      style[key] = this.value()
      this.skipSpace()
      if (this.char() === ',') this.index += 1
      this.skipSpace()
    }
    this.expect('}')
    this.expect('}')
    return style
  }

  action() {
    this.expect('{')
    this.skipSpace()
    const value = this.array()
    this.expect('}')
    if (!ACTIONS.has(value[0]) || typeof value[1] !== 'string') throw errorAt(this.source, this.index, '动作只允许 set、toggle、push、pop、reset')
    return value
  }
}

function validateProps(type, props, source, index) {
  if (props.columns != null && typeof props.columns !== 'number' && typeof props.columns !== 'string') {
    throw errorAt(source, index, 'columns 只允许数字或列宽字符串')
  }
  if (type === 'When' && (typeof props.state !== 'string' || !('equals' in props))) {
    throw errorAt(source, index, 'When 需要 state 和 equals')
  }
  if (type === 'Table' && (!Array.isArray(props.headers) || !Array.isArray(props.rows))) {
    throw errorAt(source, index, 'Table 需要 headers 和 rows')
  }
}

function errorAt(source, index, message) {
  const line = source.slice(0, index).split('\n').length
  const error = new Error(`第 ${line} 行：${message}`)
  error.line = line
  return error
}
