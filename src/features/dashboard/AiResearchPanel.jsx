import { useEffect, useRef, useState } from 'react'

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

    const heading = line.match(/^(#{1,6})\s+(.+)$/)
    if (heading) {
      const level = heading[1].length
      const Heading = level <= 3 ? 'h3' : level === 4 ? 'h4' : 'h5'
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
      !/^#{1,6}\s+/.test(lines[index].trim()) &&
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

function AiResearchPanelContent({ ownerUserId, holderName = '' }) {
  const requestSequence = useRef(0)
  const [marketOpportunities, setMarketOpportunities] = useState([])
  const [marketDataStatus, setMarketDataStatus] = useState('')
  const [question, setQuestion] = useState('')
  const [reply, setReply] = useState('')
  const [model, setModel] = useState('')
  const [generatedAt, setGeneratedAt] = useState('')
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(false)

  useEffect(() => () => {
    requestSequence.current += 1
  }, [])

  const runResearch = async (event) => {
    event.preventDefault()
    if (isLoading) return
    const requestId = ++requestSequence.current
    setIsLoading(true)
    setError('')
    setReply('')
    setMarketOpportunities([])
    setMarketDataStatus('')
    try {
      const marketResponse = await fetch('/api/market-opportunities', {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      })
      if (marketResponse.ok) {
        const marketResult = await marketResponse.json().catch(() => ({}))
        if (requestId === requestSequence.current) {
          setMarketOpportunities(Array.isArray(marketResult.opportunities) ? marketResult.opportunities : [])
          setMarketDataStatus(String(marketResult.status || ''))
        }
      } else if (requestId === requestSequence.current) {
        setMarketDataStatus('market_data_unavailable')
      }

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
      if (requestId !== requestSequence.current) return
      setReply(String(result.reply || 'No research was returned.'))
      setMarketOpportunities(Array.isArray(result.marketOpportunities) ? result.marketOpportunities : [])
      setMarketDataStatus(String(result.marketDataStatus || ''))
      setModel(String(result.model || result.provider || 'AI'))
      setGeneratedAt(String(result.generatedAt || ''))
    } catch (requestError) {
      if (requestId === requestSequence.current) {
        setError(requestError.message || 'AI research is temporarily unavailable.')
      }
    } finally {
      if (requestId === requestSequence.current) setIsLoading(false)
    }
  }

  return (
    <article className="panel ai-research-panel" aria-labelledby="ai-research-title">
      <div className="section-head">
        <div>
          <span className="ai-research-eyebrow">YIELDFLOW INTELLIGENCE</span>
          <h2 id="ai-research-title">AI investment research</h2>
          <p>Research verified Indian government securities, bank FDs and highly rated corporate bonds, then compare the available evidence with your portfolio maturities.</p>
        </div>
        <span className="ai-research-mark" aria-hidden="true">✦</span>
      </div>
      <form className="ai-research-form" onSubmit={runResearch}>
        <label htmlFor="ai-research-question">What would you like to research? <span>(optional)</span></label>
        <textarea
          id="ai-research-question"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          maxLength={500}
          rows={2}
          placeholder="e.g. Find verified low-risk options for investments maturing in the next 90 days."
          disabled={isLoading}
        />
        <div className="ai-research-actions">
          <span>Only selected investment facts are shared; personal identifiers are excluded.</span>
          <button className="primary-btn" type="submit" disabled={isLoading}>
            {isLoading ? 'Researching…' : 'Research market opportunities'}
          </button>
        </div>
      </form>
      <p className="ai-research-market-note">
        Only fresh, admin-verified market records with source links are shown. Rates and offers are not generated by AI; an empty list means no current verified records are available in YieldFlow.
      </p>
      {error ? <p className="ai-research-error" role="alert">{error}</p> : null}
      {(reply || marketDataStatus) ? (
        <>
          <section className="ai-research-result" aria-live="polite" aria-label="AI research result">
          <div className="ai-research-result-meta">
            <strong>Market research</strong>
            <span>{model || 'Sourced opportunity catalogue'}{generatedAt ? ` · ${new Date(generatedAt).toLocaleString()}` : ''}</span>
          </div>
          {reply ? <ResearchMarkdown content={reply} /> : <p>The AI explanation is unavailable, but the verified market records below remain available for review.</p>}
          <p>For education only, not personalized investment, tax or legal advice. Verify time-sensitive facts with authoritative sources before acting.</p>
          <section className="ai-research-opportunities" aria-label="Verified market opportunities">
            <div className="ai-research-result-meta">
              <strong>Verified market opportunities</strong>
              <span>{marketDataStatus === 'verified_records_available' ? `${marketOpportunities.length} current records` : marketDataStatus === 'market_data_unavailable' ? 'Market data unavailable' : 'No current verified records'}</span>
            </div>
            {marketOpportunities.length ? (
              <div className="ai-research-opportunity-list">
                {marketOpportunities.map((offer) => (
                  <article className="ai-research-opportunity" key={offer.recordId}>
                    <div className="ai-research-opportunity-heading">
                      <div>
                        <strong>{offer.productName}</strong>
                        <span>{offer.issuer} · {offer.category.replaceAll('_', ' ')}</span>
                      </div>
                      <strong>{Number(offer.annualRatePercent).toFixed(2)}%</strong>
                    </div>
                    <p>{offer.availabilityType.replaceAll('_', ' ')} · {offer.rateType.replaceAll('_', ' ')}{offer.tenureMonths != null ? ` · ${offer.tenureMonths} months` : ''}{offer.maturityDate ? ` · Matures ${offer.maturityDate}` : ''}</p>
                    {offer.creditRating ? <p>Rating: {offer.creditRating} ({offer.ratingAgency}) — rating is not a guarantee against default or loss.</p> : null}
                    {offer.category === 'bank_fd' ? (
                      <p>Verify current DICGC insurance eligibility and aggregate coverage for all deposits held at the same bank. <a href="https://www.dicgc.org.in/guide-to-deposit-insurance" target="_blank" rel="noreferrer">DICGC deposit-insurance guide</a>.</p>
                    ) : null}
                    {offer.category === 'government_security' ? <p>Government securities can fluctuate in market value before maturity; SDLs are state-government borrowings, not central-government securities.</p> : null}
                    {offer.minimumInvestment != null ? <p>Minimum investment: ₹{Number(offer.minimumInvestment).toLocaleString('en-IN')}</p> : null}
                    {offer.maximumInvestment != null ? <p>Maximum investment: ₹{Number(offer.maximumInvestment).toLocaleString('en-IN')}</p> : null}
                    {offer.payoutFrequency ? <p>Payout: {offer.payoutFrequency}</p> : null}
                    {offer.liquidityTerms ? <p>Liquidity: {offer.liquidityTerms}</p> : null}
                    {offer.eligibility ? <p>Eligibility: {offer.eligibility}</p> : null}
                    {offer.riskNotes ? <p>Risk notes: {offer.riskNotes}</p> : null}
                    <p>Effective: {offer.effectiveDate} · Verified: {offer.verifiedAt ? new Date(offer.verifiedAt).toLocaleString() : 'Not recorded'}</p>
                    <a href={offer.sourceUrl} target="_blank" rel="noreferrer">{offer.sourceName} — verify source</a>
                  </article>
                ))}
              </div>
            ) : (
              <p>{marketDataStatus === 'market_data_unavailable' ? 'YieldFlow could not load the market catalogue. Try again later; no market rates have been inferred.' : 'No fresh, verified market offers are currently available. YieldFlow will not substitute AI-generated rates or stale offers.'}</p>
            )}
          </section>
          </section>
        </>
      ) : null}
    </article>
  )
}

export default function AiResearchPanel(props) {
  const identity = `${props.ownerUserId || ''}:${props.holderName || ''}`
  return <AiResearchPanelContent key={identity} {...props} />
}
