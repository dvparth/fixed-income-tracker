import { useState } from 'react'

export default function AiResearchPanel({ ownerUserId }) {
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
      const query = ownerUserId
        ? `?ownerUserId=${encodeURIComponent(ownerUserId)}`
        : ''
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
          <pre>{reply}</pre>
          <p>For education only, not personalized investment, tax or legal advice. Verify time-sensitive facts with authoritative sources before acting.</p>
        </section>
      ) : null}
    </article>
  )
}
