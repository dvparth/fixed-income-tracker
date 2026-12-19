import { useMemo, useState } from 'react'

const numberOrZero = (value) => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

const currency = (value) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(Number(value || 0))

const NumericField = ({ label, value, onChange, hint }) => (
  <label className="field tax-api-field">
    <span>{label}</span>
    <input
      type="number"
      min="0"
      step="1"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder="0"
    />
    {hint ? <small>{hint}</small> : null}
  </label>
)

const RegimeResult = ({ title, result }) => {
  if (!result) return null
  return (
    <section className="tax-api-regime-card">
      <div className="section-head">
        <div>
          <h4>{title}</h4>
          <p>Tax before TDS, TCS and advance-tax credits</p>
        </div>
        <strong>{currency(result.totalTax)}</strong>
      </div>
      <dl className="tax-api-result-grid">
        <div><dt>Gross total income</dt><dd>{currency(result.grossTotalIncome)}</dd></div>
        <div><dt>Deductions</dt><dd>{currency(result.deductions)}</dd></div>
        <div><dt>Taxable income</dt><dd>{currency(result.totalIncome)}</dd></div>
        <div><dt>Rebate</dt><dd>{currency(result.rebate87A)}</dd></div>
        <div><dt>Surcharge</dt><dd>{currency(result.surcharge)}</dd></div>
        <div><dt>Cess</dt><dd>{currency(result.cess)}</dd></div>
      </dl>
      <details>
        <summary>View calculation working</summary>
        <ol className="tax-api-trace">
          {(result.trace || []).map((step, index) => (
            <li key={`${step.section || 'step'}-${index}`}>
              <span>{step.label}{step.section ? ` (${step.section})` : ''}</span>
              {Number.isFinite(Number(step.amount)) ? <strong>{currency(step.amount)}</strong> : null}
              {step.note ? <small>{step.note}</small> : null}
            </li>
          ))}
        </ol>
      </details>
    </section>
  )
}

export default function IncomeTaxCalculator({ ownerName, selectedFinancialYear }) {
  const [age, setAge] = useState('')
  const [residentialStatus, setResidentialStatus] = useState('resident')
  const [regime, setRegime] = useState('both')
  const [income, setIncome] = useState({
    salary: '',
    otherIncome: '',
    savingsInterest: '',
    businessIncome: '',
    dividendIncome: '',
    familyPension: '',
  })
  const [deductions, setDeductions] = useState({
    sec80C: '',
    sec80CCD1B: '',
    sec80D: '',
    sec80E: '',
    sec80DD: '',
    sec80U: '',
    other: '',
  })
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)
  const [isCalculating, setIsCalculating] = useState(false)

  const interestSummary = result?.interestSummary
  const closedCount = useMemo(
    () => (interestSummary?.investmentBreakdown || []).filter(
      (item) => String(item.status || '').toLowerCase() === 'closed',
    ).length,
    [interestSummary],
  )
  const futureMaturityCount = useMemo(
    () => (interestSummary?.investmentBreakdown || []).filter(
      (item) => item.maturityDate && item.maturityDate > `${Number(selectedFinancialYear.slice(0, 4)) + 1}-03-31`,
    ).length,
    [interestSummary, selectedFinancialYear],
  )

  const updateIncome = (key, value) => setIncome((current) => ({ ...current, [key]: value }))
  const updateDeduction = (key, value) => setDeductions((current) => ({ ...current, [key]: value }))

  const calculate = async (event) => {
    event.preventDefault()
    setError(null)
    setResult(null)

    if (!ownerName) {
      setError({ message: 'Select an owner from the dashboard before calculating tax.' })
      return
    }
    if (age === '' || !Number.isInteger(Number(age)) || Number(age) < 0 || Number(age) > 120) {
      setError({ message: 'Enter the taxpayer age for the selected financial year.' })
      return
    }
    if (residentialStatus !== 'resident') {
      setError({
        message: 'The free API contract does not expose a residential-status input. This calculator currently supports resident individuals only; no estimate was requested.',
      })
      return
    }

    const toAmount = (value) => numberOrZero(value)
    const requestBody = {
      age: Number(age),
      residentialStatus,
      regime,
      income: Object.fromEntries(
        Object.entries(income).map(([key, value]) => [key, toAmount(value)]),
      ),
      deductions: {
        ...Object.fromEntries(
          Object.entries(deductions)
            .filter(([key]) => key !== 'sec80D')
            .map(([key, value]) => [key, toAmount(value)]),
        ),
        sec80D: { self: toAmount(deductions.sec80D) },
      },
    }

    try {
      setIsCalculating(true)
      const query = new URLSearchParams({
        fy: selectedFinancialYear,
        ownerName,
      })
      const response = await fetch(`/api/tax-calculation?${query.toString()}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(requestBody),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(payload)
        if (payload.interestSummary) {
          setResult({ interestSummary: payload.interestSummary, provider: { name: payload.provider || 'Free tax API' } })
        }
        return
      }
      setResult(payload)
    } catch (calculationError) {
      setError({ message: calculationError.message || 'Unable to reach the tax calculation service.' })
    } finally {
      setIsCalculating(false)
    }
  }

  const taxResult = result?.calculation

  return (
    <section className="tax-api-panel">
      <div className="section-head">
        <div>
          <h3>Income-tax calculation</h3>
          <p>
            {ownerName
              ? `Estimate ${ownerName}’s tax for FY ${selectedFinancialYear} using portfolio interest and your other income inputs.`
              : 'Select an owner to prepare a financial-year tax calculation.'}
          </p>
        </div>
        {result?.provider?.verified ? <span className="pill open">Verified API rules</span> : null}
      </div>

      <form onSubmit={calculate} className="tax-api-form">
        <div className="tax-api-form-grid">
          <NumericField label="Age during the selected FY" value={age} onChange={setAge} />
          <label className="field tax-api-field">
            <span>Residential status</span>
            <select value={residentialStatus} onChange={(event) => setResidentialStatus(event.target.value)}>
              <option value="resident">Resident individual</option>
              <option value="non-resident">Non-resident / NRI</option>
            </select>
          </label>
          <label className="field tax-api-field">
            <span>Tax regime</span>
            <select value={regime} onChange={(event) => setRegime(event.target.value)}>
              <option value="both">Compare old and new</option>
              <option value="new">New regime</option>
              <option value="old">Old regime</option>
            </select>
          </label>
        </div>

        <details className="tax-api-input-details" open>
          <summary>Other taxable income (annual amounts)</summary>
          <div className="tax-api-form-grid">
            <NumericField label="Salary income" value={income.salary} onChange={(value) => updateIncome('salary', value)} />
            <NumericField label="Other income" value={income.otherIncome} onChange={(value) => updateIncome('otherIncome', value)} />
            <NumericField label="Savings-account interest" value={income.savingsInterest} onChange={(value) => updateIncome('savingsInterest', value)} />
            <NumericField label="Business / professional income" value={income.businessIncome} onChange={(value) => updateIncome('businessIncome', value)} />
            <NumericField label="Dividend income" value={income.dividendIncome} onChange={(value) => updateIncome('dividendIncome', value)} />
            <NumericField label="Family pension" value={income.familyPension} onChange={(value) => updateIncome('familyPension', value)} />
          </div>
        </details>

        <details className="tax-api-input-details">
          <summary>Old-regime deductions (annual amounts)</summary>
          <div className="tax-api-form-grid">
            <NumericField label="Section 80C" value={deductions.sec80C} onChange={(value) => updateDeduction('sec80C', value)} />
            <NumericField label="Section 80CCD(1B)" value={deductions.sec80CCD1B} onChange={(value) => updateDeduction('sec80CCD1B', value)} />
            <NumericField label="Section 80D" value={deductions.sec80D} onChange={(value) => updateDeduction('sec80D', value)} />
            <NumericField label="Section 80E" value={deductions.sec80E} onChange={(value) => updateDeduction('sec80E', value)} />
            <NumericField label="Section 80DD" value={deductions.sec80DD} onChange={(value) => updateDeduction('sec80DD', value)} />
            <NumericField label="Section 80U" value={deductions.sec80U} onChange={(value) => updateDeduction('sec80U', value)} />
            <NumericField label="Other eligible deductions" value={deductions.other} onChange={(value) => updateDeduction('other', value)} />
          </div>
          <small>Enter only deductions actually eligible and supported by records. The API applies its statutory caps.</small>
        </details>

        <button className="primary-btn" type="submit" disabled={isCalculating || !ownerName}>
          {isCalculating ? 'Calculating…' : 'Calculate FY tax'}
        </button>
      </form>

      {error ? (
        <div className="status-banner error" role="alert">
          <strong>{error.code === 'TAX_RULES_UNVERIFIED' ? 'Tax rules not verified for this FY' : 'Tax calculation unavailable'}</strong>
          <p>{error.message || 'The tax service could not complete this calculation.'}</p>
          {error.code === 'TAX_RULES_UNVERIFIED' && error.interestSummary ? (
            <p>Portfolio interest is still available below. No tax amount has been estimated using provisional rules.</p>
          ) : null}
        </div>
      ) : null}

      {result?.interestSummary ? (
        <section className="tax-api-interest-summary">
          <div className="section-head">
            <div>
              <h4>Portfolio interest included</h4>
              <p>FY-accrued / taxable-interest estimate from open and closed investments.</p>
            </div>
            <strong>{currency(result.interestSummary.totalEstimatedTaxableInterest)}</strong>
          </div>
          <div className="tax-api-summary-meta">
            <span>{result.interestSummary.investmentCount || result.interestSummary.investmentBreakdown?.length || 0} investments included</span>
            <span>{closedCount} closed investments included</span>
            <span>{futureMaturityCount} investments mature after this FY</span>
          </div>
        </section>
      ) : null}

      {taxResult ? (
        <section className="tax-api-results">
          <div className="section-head">
            <div>
              <h4>Tax calculation result</h4>
              <p>{result.provider?.name} · Rules {result.provider?.rulesVersion} · {result.provider?.source}</p>
            </div>
            <strong>{result.calculation.recommended === 'new' ? 'New regime' : 'Old regime'} suggested by API</strong>
          </div>
          <div className="tax-api-regime-grid">
            {taxResult.new ? <RegimeResult title="New tax regime" result={taxResult.new} /> : null}
            {taxResult.old ? <RegimeResult title="Old tax regime" result={taxResult.old} /> : null}
          </div>
          <p className="tax-api-disclaimer">
            This is an estimate based on the income and deductions entered. The free API does not accept rupee TDS/TCS or advance-tax credits, so displayed tax is before those credits. TDS percentages are not treated as tax already paid. Verify the result against Form 26AS / AIS and the applicable law before filing.
          </p>
        </section>
      ) : null}
    </section>
  )
}
