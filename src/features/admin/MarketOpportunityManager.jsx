import { useEffect, useState } from 'react'

const emptyForm = {
  productKey: '',
  category: 'bank_fd',
  issuer: '',
  productName: '',
  instrumentType: '',
  rateType: 'published_rate',
  availabilityType: 'offer',
  annualRatePercent: '',
  tenureMonths: '',
  maturityDate: '',
  minimumInvestment: '',
  maximumInvestment: '',
  creditRating: '',
  ratingAgency: '',
  ratingScale: 'long_term',
  payoutFrequency: '',
  liquidityTerms: '',
  eligibility: '',
  riskNotes: '',
  sourceName: '',
  sourceUrl: '',
  effectiveDate: '',
  expiryDate: '',
  verificationStatus: 'pending',
  verifiedAt: '',
  supersedesRecordId: '',
}

const categories = [
  ['government_security', 'Government security'],
  ['bank_fd', 'Bank fixed deposit'],
  ['corporate_bond', 'Corporate bond'],
]

const rateTypes = [
  ['published_rate', 'Published annual rate'],
  ['coupon_rate', 'Coupon rate'],
  ['yield_to_maturity', 'Yield to maturity'],
  ['discount_yield', 'Discount yield'],
]

function Field({ label, name, value, onChange, type = 'text', required = false, step }) {
  return (
    <label className="market-admin-field">
      <span>{label}</span>
      <input
        name={name}
        type={type}
        value={value}
        onChange={(event) => onChange(name, event.target.value)}
        required={required}
        step={step}
      />
    </label>
  )
}

export default function MarketOpportunityManager() {
  const [form, setForm] = useState(emptyForm)
  const [records, setRecords] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    let ignore = false
    fetch('/api/admin/market-opportunities', { credentials: 'include', headers: { Accept: 'application/json' } })
      .then(async (response) => {
        const result = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(result.message || 'Market catalogue could not be loaded.')
        if (!ignore) setRecords(Array.isArray(result.records) ? result.records : [])
      })
      .catch((requestError) => {
        if (!ignore) setError(requestError.message || 'Market catalogue could not be loaded.')
      })
      .finally(() => {
        if (!ignore) setIsLoading(false)
      })
    return () => {
      ignore = true
    }
  }, [])

  const updateField = (name, value) => {
    setForm((current) => ({ ...current, [name]: value }))
    setError('')
    setMessage('')
  }

  const submitRecord = async (event) => {
    event.preventDefault()
    if (isSaving) return
    setIsSaving(true)
    setError('')
    setMessage('')
    const numericFields = ['annualRatePercent', 'tenureMonths', 'minimumInvestment', 'maximumInvestment']
    const payload = { ...form }
    numericFields.forEach((field) => {
      if (payload[field] === '') delete payload[field]
      else payload[field] = Number(payload[field])
    })
    ;['maturityDate', 'expiryDate'].forEach((field) => {
      if (!payload[field]) delete payload[field]
    })
    if (payload.verificationStatus === 'verified') {
      payload.verifiedAt = payload.verifiedAt
        ? new Date(payload.verifiedAt).toISOString()
        : new Date().toISOString()
    } else {
      delete payload.verifiedAt
    }
    if (!payload.supersedesRecordId) delete payload.supersedesRecordId

    try {
      const response = await fetch('/api/admin/market-opportunities', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.message || 'Market record could not be saved.')
      setMessage(`Record saved as version ${result.record.version} (${result.record.verificationStatus}).`)
      setForm(emptyForm)
      const refresh = await fetch('/api/admin/market-opportunities', {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      })
      const refreshed = await refresh.json().catch(() => ({}))
      if (refresh.ok) setRecords(Array.isArray(refreshed.records) ? refreshed.records : [])
    } catch (requestError) {
      setError(requestError.message || 'Market record could not be saved.')
    } finally {
      setIsSaving(false)
    }
  }

  const updateCandidates = records.filter((record) => record.status === 'active')

  return (
    <article className="panel market-admin-panel">
      <div className="section-head">
        <div>
          <h2>Market opportunity catalogue</h2>
          <p>Enter facts checked against the original issuer or official source. Only verified, fresh records appear in user research.</p>
        </div>
        <strong>{records.length} records</strong>
      </div>

      <form className="market-admin-form" onSubmit={submitRecord}>
        <div className="market-admin-grid">
          <label className="market-admin-field">
            <span>Category</span>
            <select value={form.category} onChange={(event) => updateField('category', event.target.value)}>
              {categories.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </select>
          </label>
          <Field label="Product key (stable ID)" name="productKey" value={form.productKey} onChange={updateField} required />
          <Field label="Issuer / institution" name="issuer" value={form.issuer} onChange={updateField} required />
          <Field label="Product / security name" name="productName" value={form.productName} onChange={updateField} required />
          <Field label="Instrument type" name="instrumentType" value={form.instrumentType} onChange={updateField} />
          <label className="market-admin-field">
            <span>Rate measure</span>
            <select value={form.rateType} onChange={(event) => updateField('rateType', event.target.value)}>
              {rateTypes.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </select>
          </label>
          <label className="market-admin-field">
            <span>Availability classification</span>
            <select value={form.availabilityType} onChange={(event) => updateField('availabilityType', event.target.value)}>
              <option value="offer">Published offer / primary issuance</option>
              <option value="market_observation">Observed market trade</option>
              <option value="reference_yield">Reference yield / benchmark</option>
            </select>
          </label>
          <Field label="Annual rate / yield (%)" name="annualRatePercent" type="number" step="0.001" value={form.annualRatePercent} onChange={updateField} required />
          <Field label="Tenure (months)" name="tenureMonths" type="number" step="1" value={form.tenureMonths} onChange={updateField} />
          <Field label="Maturity date" name="maturityDate" type="date" value={form.maturityDate} onChange={updateField} />
          <Field label="Minimum investment (₹)" name="minimumInvestment" type="number" step="1" value={form.minimumInvestment} onChange={updateField} />
          <Field label="Maximum investment (₹)" name="maximumInvestment" type="number" step="1" value={form.maximumInvestment} onChange={updateField} />
          {form.category === 'corporate_bond' ? (
            <>
              <Field label="Credit rating" name="creditRating" value={form.creditRating} onChange={updateField} required />
              <Field label="Rating agency" name="ratingAgency" value={form.ratingAgency} onChange={updateField} required />
              <label className="market-admin-field">
                <span>Rating scale</span>
                <select value={form.ratingScale} onChange={(event) => updateField('ratingScale', event.target.value)}>
                  <option value="long_term">Long term</option>
                  <option value="short_term">Short term</option>
                </select>
              </label>
            </>
          ) : null}
          <Field label="Payout frequency / structure" name="payoutFrequency" value={form.payoutFrequency} onChange={updateField} />
          <Field label="Liquidity / exit terms" name="liquidityTerms" value={form.liquidityTerms} onChange={updateField} />
          <Field label="Eligibility conditions" name="eligibility" value={form.eligibility} onChange={updateField} />
          <Field label="Risk notes" name="riskNotes" value={form.riskNotes} onChange={updateField} />
          <Field label="Source name" name="sourceName" value={form.sourceName} onChange={updateField} required />
          <Field label="Official source URL (HTTPS)" name="sourceUrl" value={form.sourceUrl} onChange={updateField} required />
          <Field label="Effective date" name="effectiveDate" type="date" value={form.effectiveDate} onChange={updateField} required />
          <Field label="Expiry date (if known)" name="expiryDate" type="date" value={form.expiryDate} onChange={updateField} />
          <label className="market-admin-field">
            <span>Verification state</span>
            <select value={form.verificationStatus} onChange={(event) => updateField('verificationStatus', event.target.value)}>
              <option value="pending">Pending review</option>
              <option value="verified">Verified against source</option>
              <option value="rejected">Rejected</option>
            </select>
          </label>
          <label className="market-admin-field">
            <span>Supersede prior version (optional)</span>
            <select value={form.supersedesRecordId} onChange={(event) => updateField('supersedesRecordId', event.target.value)}>
              <option value="">New product record</option>
              {updateCandidates.map((record) => (
                <option value={record.recordId} key={record.recordId}>
                  {record.productKey} · v{record.version} · {record.verificationStatus} · {record.productName}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="market-admin-actions">
          <p>Verify the original source yourself before selecting “Verified”. Rates, ratings and availability must never be inferred.</p>
          <button className="primary-btn" type="submit" disabled={isSaving}>
            {isSaving ? 'Saving record…' : 'Save market record'}
          </button>
        </div>
      </form>
      {error ? <p className="ai-research-error" role="alert">{error}</p> : null}
      {message ? <p className="market-admin-success" role="status">{message}</p> : null}

      <div className="market-admin-records">
        <h3>Recent catalogue records</h3>
        {isLoading ? <p>Loading records…</p> : records.length ? records.slice(0, 20).map((record) => (
          <div className="market-admin-record" key={record.recordId}>
            <div>
              <strong>{record.productName}</strong>
              <span>{record.issuer} · {record.category.replaceAll('_', ' ')} · v{record.version}</span>
            </div>
            <div>
              <strong>{Number(record.annualRatePercent).toFixed(2)}%</strong>
              <span>{record.verificationStatus} · {record.availabilityType} · {record.status}</span>
            </div>
            <a href={record.sourceUrl} target="_blank" rel="noreferrer">Source</a>
          </div>
        )) : <p>No market records have been entered yet.</p>}
      </div>
    </article>
  )
}
