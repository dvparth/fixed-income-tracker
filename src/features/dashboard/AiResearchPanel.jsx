import { useState } from 'react'

const renderInlineMarkdown = (text, keyPrefix) => {
  const parts = String(text).split(/(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|_[^_]+_)/g)
  return parts.map((part, index) => {
    const key = keyPrefix + '-' + index
    if ((part.startsWith('**') && part.endsWith('**')) || (part.startsWith('__') && part.endsWith('__'))) {
      return <strong key={key}>{part.slice(2, -2)}</strong>
    }
    if ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_'))) {
      return <em key={key}>{part.slice(1, -1)}</em>
    }
    return part
  })
}

const isTableRow = (line) => /^\s*\|.*\|\s*$/.test(line)
const splitTableRow = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim())
const isTableDivider = (line) => isTableRow(line) && splitTableRow(line).every((cell) => /^:?-{3,}:?$/.test(cell))

function ResearchMarkdown({ content }) {
  const lines = String(content || '').replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index].trim()
    if (!line) {
      index += 1
      continue
    }

    if (isTableRow(line) && index + 1 < lines.length && isTableDivider(lines[index + 1].trim())) {
      const headers = splitTableRow(line)
      index += 2
      const rows = []
      while (index < lines.length && isTableRow(lines[index].trim())) {
        rows.push(splitTableRow(lines[index].trim()))
        index += 1
      }
      blocks.push(
        <div className="ai-research-table-wrap" key={blocks.length}>
          <table className="ai-research-table">
            <thead><tr>{headers.map((cell, cellIndex) => <th key={cellIndex}>{renderInlineMarkdown(cell, 'th-' + blocks.length + '-' + cellIndex)}</th>)}</tr></thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {headers.map((_, cellIndex) => (
                    <td key={cellIndex}>{renderInlineMarkdown(row[cellIndex] || '', 'td-' + blocks.length + '-' + rowIndex + '-' + cellIndex)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
      continue
    }

    const heading = line.match(/^(#{1,3})\s+(.+)$/)
    if (heading) {
      const level = heading[1].length
      const Heading = level === 1 ? 'h3' : level === 2 ? 'h4' : 'h5'
      blocks.push(<Heading key={blocks.length}>{renderInlineMarkdown(heading[2], 'heading-' + blocks.length)}</Heading>)
      index += 1
      continue
    }

    if (/^[-*]\s+/.test(line)) {
      const items = []
      while (index < lines.length && /^[-*]\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^[-*]\s+/, ''))
        index += 1
      }
      blocks.push(<ul key={blocks.length}>{items.map((item, itemIndex) => <li key={itemIndex}>{renderInlineMarkdown(item, 'ul-' + blocks.length + '-' + itemIndex)}</li>)}</ul>)
      continue
    }

    if (/^\d+[.)]\s+/.test(line)) {
      const items = []
      while (index < lines.length && /^\d+[.)]\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^\d+[.)]\s+/, ''))
        index += 1
      }
      blocks.push(<ol key={blocks.length}>{items.map((item, itemIndex) => <li key={itemIndex}>{renderInlineMarkdown(item, 'ol-' + blocks.length + '-' + itemIndex)}</li>)}</ol>)
      continue
    }

    const paragraph = [line]
    index += 1
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^#{1,3}\s+/.test(lines[index].trim()) &&
      !/^[-*]\s+/.test(lines[index].trim()) &&
      !/^\d+[.)]\s+/.test(lines[index].trim()) &&
      !(isTableRow(lines[index].trim()) && index + 1 < lines.length && isTableDivider(lines[index + 1].trim()))
    ) {
      paragraph.push(lines[index].trim())
      index += 1
    }
    blocks.push(<p key={blocks.length}>{renderInlineMarkdown(paragraph.join(' '), 'p-' + blocks.length)}</p>)
  }

  return <div className="ai-research-markdown">{blocks}</div>
}

export default function AiResearchPanel({ ownerUserId, holderName = '' }) {
  const [question, setQuestion] = useState('')
  const [reply, setReply] = useState('')
  const [model, setModel] = useState('')
  const [generatedAt, setGeneratedAt] = useState('')
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(false)

  const runResearch = async (event) => {
    event.preventDefault()
    if (isLoading) return
    setIsLoading(true)
    setError('')
    setReply('')
    try {
      const queryParams = new URLSearchParams()
      if (ownerUserId) queryParams.set('ownerUserId', ownerUserId)
      if (holderName.trim()) queryParams.set('holderName', holderName.trim())
      const query = queryParams.toString() ? `?${queryParams.toString()}` : ''
      const response = await fetch(`/api/ai/investment-research${query}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(question.trim() ? { question: question.trim() } : {}),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(result.message || 'AI research could not be completed.')
      }
      setReply(String(result.reply || 'No research was returned.'))
      setModel(String(result.model || result.provider || 'AI'))
      setGeneratedAt(String(result.generatedAt || ''))
    } catch (requestError) {
      setError(requestError.message || 'AI research is temporarily unavailable.')
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <article className="panel ai-research-panel" aria-labelledby="ai-research-title">
      <div className="section-head">
        <div>
          <span className="ai-research-eyebrow">YIELDFLOW INTELLIGENCE</span>
          <h2 id="ai-research-title">AI investment research</h2>
          <p>Get an educational review of portfolio concentration, maturities, interest-rate exposure and reinvestment considerations.</p>
        </div>
        <span className="ai-research-mark" aria-hidden="true">✦</span>
      </div>
      <form className="ai-research-form" onSubmit={runResearch}>
        <label htmlFor="ai-research-question">What would you like to understand? <span>(optional)</span></label>
        <textarea
          id="ai-research-question"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          maxLength={500}
          rows={2}
          placeholder="e.g. Review my maturity ladder and reinvestment risks."
          disabled={isLoading}
        />
        <div className="ai-research-actions">
          <span>Only selected investment facts are shared; personal identifiers are excluded.</span>
          <button className="primary-btn" type="submit" disabled={isLoading}>
            {isLoading ? 'Researching…' : 'Research my portfolio'}
          </button>
        </div>
      </form>
      <p className="ai-research-market-note">
        Live market search is not connected yet. The analysis will disclose when current rates or market trends cannot be verified.
      </p>
      {error ? <p className="ai-research-error" role="alert">{error}</p> : null}
      {reply ? (
        <section className="ai-research-result" aria-live="polite" aria-label="AI research result">
          <div className="ai-research-result-meta">
            <strong>Research summary</strong>
            <span>{model}{generatedAt ? ` · ${new Date(generatedAt).toLocaleString()}` : ''}</span>
          </div>
          <ResearchMarkdown content={reply} />
          <p>For education only, not personalized investment, tax or legal advice. Verify time-sensitive facts with authoritative sources before acting.</p>
        </section>
      ) : null}
    </article>
  )
}
