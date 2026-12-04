export function reduce(state, action) {
  const next = { ...state }
  const [name, key, value] = action
  if (name === 'set') next[key] = value
  else if (name === 'toggle') next[key] = !state[key]
  else if (name === 'push') next[key] = [...(state[key] ?? []), value]
  else if (name === 'pop') next[key] = (state[key] ?? []).slice(0, -1)
  else if (name === 'reset') delete next[key]
  return next
}

export function visible(node, state) {
  if (node.type !== 'When') return true
  return state[node.props.state] === node.props.equals
}

export function filterRows(rows, props, state) {
  return rows.filter(row => (props.filters ?? []).every(filter => {
    const cell = String(row[filter.column] ?? '')
    const value = String(state[filter.state] ?? '')
    if (!value) return true
    return filter.match === 'contains' ? cell.includes(value) : cell === value
  }))
}
