const inputs = {
  receipt: [], statement: [], link: ['lineId'], classify: ['category'],
  undo: [], neither: [], defer: []
}

export function validate(command) {
  if (!command || !Object.hasOwn(inputs, command.action) || typeof command.action !== 'string')
    throw Error('Unknown action')
  const {action, requestId} = command
  const fields = ['action', 'requestId', ...inputs[action]]
  if (!['receipt','statement'].includes(action)) fields.push('caseId','revision')
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId) ||
      fields.length !== Object.keys(command).length ||
      fields.some(k => k === 'revision' ? !Number.isSafeInteger(command[k]) :
        typeof command[k] !== 'string' || !command[k] || command[k].length > 160))
    throw Error('Invalid command')
  return JSON.stringify(command,fields)
}

export const categories = Object.freeze(['Shopping','Dining','Transport','Groceries','Services','Other'])

export function transition(current, { revision, action, lineId, category }) {
  if (!current || current.revision !== revision) throw Error('Revision conflict')
  if (action === 'undo') {
    if (current.status !== 'resolved') throw Error('Nothing to undo')
    return {status:'open', choice:null}
  }
  if (!['open','deferred'].includes(current.status)) throw Error('Case is not actionable')
  if (action === 'defer' && current.status === 'open') return {status:'deferred', choice:null}
  if (action === 'classify' && current.kind === 'category' && categories.includes(category))
    return {status:'resolved', choice:category}
  if (action === 'neither' && current.kind === 'match') return {status:'resolved', choice:'neither'}
  if (action === 'link' && current.kind === 'match' && current.candidates.includes(lineId))
    return {status:'resolved', choice:lineId}
  throw Error('Invalid choice for this case')
}
