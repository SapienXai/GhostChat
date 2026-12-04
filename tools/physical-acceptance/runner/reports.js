export const scenarios = [
  'same-wifi',
  'different-networks',
  'hotspot',
  'mixed-store',
  'apex-subdomain',
  'isolation',
  'restart',
  'network-switch',
  'artico-off',
  'ice-off',
  'relay-interruption',
  'three-peers',
  'consent'
]

export function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length ? sorted[Math.ceil(sorted.length * fraction) - 1] : null
}

export function compareReports(reports) {
  const first = reports[0]
  if (!first) return 'Choose at least two reports.'
  const expected = first.scenario === 'three-peers' ? ['A', 'B', 'C'] : ['A', 'B']
  const valid = reports.every(
    (report) =>
      report?.schema === 'ghostchat-physical-acceptance-v1' &&
      typeof report.test === 'string' &&
      /^[a-f0-9]{16}$/.test(report.test) &&
      report.test === first.test &&
      report.scenario === first.scenario &&
      scenarios.includes(report.scenario) &&
      expected.includes(report.role) &&
      ['shared', 'isolated'].includes(report.roomClass) &&
      ['apex', 'subdomain', 'isolated'].includes(report.site) &&
      Number.isInteger(report.planned) &&
      report.planned === first.planned &&
      [3, 10, 50].includes(report.planned) &&
      typeof report.finished === 'boolean' &&
      Array.isArray(report.sent) &&
      Array.isArray(report.received) &&
      report.sent.length <= 50 &&
      report.received.length <= 100 &&
      report.sent.every(
        (entry) =>
          entry &&
          Number.isInteger(entry.seq) &&
          entry.seq >= 1 &&
          entry.seq <= report.planned &&
          (entry.state === null || ['sending', 'acknowledged', 'unconfirmed', 'local'].includes(entry.state))
      ) &&
      report.received.every(
        (entry) =>
          entry &&
          expected.includes(entry.from) &&
          entry.from !== report.role &&
          Number.isInteger(entry.seq) &&
          entry.seq >= 1 &&
          entry.seq <= 50 &&
          Number.isInteger(entry.copies) &&
          entry.copies >= 1
      ) &&
      new Set(report.sent.map((entry) => entry.seq)).size === report.sent.length &&
      new Set(report.received.map((entry) => entry.from + entry.seq)).size === report.received.length
  )
  if (!valid) return 'Choose valid reports from the same invitation, scenario and batch size.'
  if (new Set(reports.map((report) => report.role)).size !== reports.length)
    return 'Choose one report per computer letter.'
  if (reports.length !== expected.length) return `Waiting for ${expected.length - reports.length} more report(s).`
  const isolation = first.scenario === 'isolation'
  if (isolation && new Set(reports.map((report) => report.roomClass)).size < 2)
    return 'Use a different website on one computer for the isolation check.'
  if (!isolation && reports.some((report) => report.roomClass !== 'shared'))
    return 'Use the shared test website on every computer for this scenario.'
  if (first.scenario === 'apex-subdomain' && new Set(reports.map((report) => report.site)).size !== 2)
    return 'Choose Apex on one computer and Subdomain on the other.'
  let expectedCopies = 0,
    receivedOnce = 0,
    duplicates = 0,
    leakage = 0,
    unsupportedAcks = 0,
    sent = 0,
    acked = 0
  for (const sender of reports) {
    for (const message of sender.sent) {
      sent++
      if (message.state === 'acknowledged') acked++
      let accepted = false
      for (const recipient of reports.filter((report) => report.role !== sender.role)) {
        const copies =
          recipient.received.find((entry) => entry.from === sender.role && entry.seq === message.seq)?.copies ?? 0
        if (recipient.roomClass !== sender.roomClass) {
          leakage += copies
          continue
        }
        expectedCopies++
        receivedOnce += Number(copies > 0)
        duplicates += Math.max(0, copies - 1)
        accepted ||= copies > 0
      }
      if (message.state === 'acknowledged' && !accepted) unsupportedAcks++
    }
  }
  const complete = reports.every(
    (report) =>
      report.finished &&
      report.sent.length === report.planned &&
      report.sent.every((entry) => ['acknowledged', 'unconfirmed', 'local'].includes(entry.state))
  )
  const misses = expectedCopies - receivedOnce
  const matched = !misses && !duplicates && !leakage && !unsupportedAcks && (isolation ? !acked : acked === sent)
  const result = !complete
    ? 'Incomplete observation'
    : matched
      ? 'Delivery targets met for the supplied reports'
      : 'Delivery targets missed'
  return [
    result,
    `${acked}/${sent} sends received a UI ACK`,
    `${receivedOnce}/${expectedCopies} expected recipient copies observed`,
    `${duplicates} duplicate copies · ${leakage} cross-room copies · ${unsupportedAcks} ACKs without a matching observation`,
    'Verify device and network assignments separately.'
  ].join('\n')
}
