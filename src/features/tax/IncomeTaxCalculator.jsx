import { useMemo, useState } from 'react'
import { requestJson } from '../deposits/depositModel.js'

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

const RegimeResult = ({ title, result, actualTds, advanceTax }) => {
  if (!result) return null
  const enteredCredits = numberOrZero(actualTds) + numberOrZero(advanceTax)
  const balanceAfterCredits = Number(result.totalTax || 0) - enteredCredits
  return (
    <section className="tax-api-regime-card">
      <div className="section-head">
        <div>
          <h4>{title}</h4>
          <p>Gross tax before TDS, TCS and advance-tax credits</p>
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
      {(enteredCredits > 0) ? (
        <div className="tax-api-balance">
          <span>{balanceAfterCredits >= 0 ? 'Indicative balance after entered credits' : 'Indicative refund after entered credits'}</span>
          <strong>{currency(Math.abs(balanceAfterCredits))}</strong>
        </div>
      ) : null}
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

export default function IncomeTaxCalculator({ ownerName, ownerProfile, selectedFinancialYear }) {
  const [accountingBasis, setAccountingBasis] = useState('')
  const [regime, setRegime] = useState('both')
  const [income, setIncome] = useState({
    salary: '',
    otherIncome: '',
    savingsInterest: '',
    businessIncome: '',
    dividendIncome: '',
    familyPension: '',
    employerNps: '',
    basicSalary: '',
    professionalTax: '',
    houseSelfOccupiedInterest: '',
    houseLetOutAnnualRent: '',
    houseLetOutMunicipalTaxes: '',
    houseLetOutInterest: '',
    stcgEquity: '',
    ltcgEquity: '',
    stcgOther: '',
    ltcgOther: '',
  })
  const [deductions, setDeductions] = useState({
    sec80C: '',
    sec80CCD1B: '',
    sec80D: '',
    sec80DParents: '',
    sec80DParentsSenior: false,
    sec80E: '',
    sec80DD: '',
    sec80U: '',
    other: '',
  })
  const [hra, setHra] = useState({
    basic: '',
    da: '',
    hraReceived: '',
    rentPaid: '',
    metro: false,
  })
  const [actualTds, setActualTds] = useState('')
  const [advanceTax, setAdvanceTax] = useState('')
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)
  const [isCalculating, setIsCalculating] = useState(false)
  const [isExpanded, setIsExpanded] = useState(false)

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
  const updateHra = (key, value) => setHra((current) => ({ ...current, [key]: value }))

  const calculate = async (event) => {
    event.preventDefault()
    setError(null)
    setResult(null)

    if (!ownerName) {
      setError({ message: 'Select an owner from the dashboard before calculating tax.' })
      return
    }
    if (!ownerProfile?.residentialStatus || (!ownerProfile.isHuf && (ownerProfile.age === null || ownerProfile.age === undefined || !Number.isInteger(Number(ownerProfile.age))))) {
      setError({ message: 'Complete this owner’s tax profile in Masters before calculating tax.' })
      return
    }
    if (ownerProfile.isHuf) {
      setError({ message: 'This owner is an HUF. The current free tax calculation service supports Individual calculations only; HUF tax calculation is not available yet.' })
      return
    }
    if (!accountingBasis) {
      setError({ message: 'Choose the cash or accrual method regularly followed for this income.' })
      return
    }
    if (ownerProfile.residentialStatus !== 'resident') {
      setError({
        message: 'The current free tax calculation service supports Resident Individuals only. It cannot yet calculate tax for Resident but Not Ordinarily Resident or Non-Resident taxpayers.',
      })
      return
    }

    const amount = (value) => numberOrZero(value)
    const hasHraInputs = hra.basic !== '' && hra.hraReceived !== '' && hra.rentPaid !== ''
    const requestBody = {
      accountingBasis,
      regime,
      income: {
        salary: amount(income.salary),
        otherIncome: amount(income.otherIncome),
        savingsInterest: amount(income.savingsInterest),
        businessIncome: amount(income.businessIncome),
        dividendIncome: amount(income.dividendIncome),
        familyPension: amount(income.familyPension),
        employerNps: amount(income.employerNps),
        basicSalary: amount(income.basicSalary),
        professionalTax: amount(income.professionalTax),
        ...(income.houseSelfOccupiedInterest !== '' || income.houseLetOutAnnualRent !== ''
          ? {
              houseProperty: {
                selfOccupiedInterest: amount(income.houseSelfOccupiedInterest),
                ...(income.houseLetOutAnnualRent !== ''
                  ? {
                      letOut: {
                        annualRent: amount(income.houseLetOutAnnualRent),
                        municipalTaxes: amount(income.houseLetOutMunicipalTaxes),
                        interest: amount(income.houseLetOutInterest),
                      },
                    }
                  : {}),
              },
            }
          : {}),
        ...(income.stcgEquity !== '' || income.ltcgEquity !== '' || income.stcgOther !== '' || income.ltcgOther !== ''
          ? {
              capitalGains: {
                stcgEquity: amount(income.stcgEquity),
                ltcgEquity: amount(income.ltcgEquity),
                stcgOther: amount(income.stcgOther),
                ltcgOther: amount(income.ltcgOther),
              },
            }
          : {}),
      },
      deductions: {
        ...Object.fromEntries(
          Object.entries(deductions)
            .filter(([key]) => key !== 'sec80D' && key !== 'sec80DParentsSenior' && key !== 'sec80DParents')
            .map(([key, value]) => [key, amount(value)]),
        ),
        sec80D: {
          self: amount(deductions.sec80D),
          parents: amount(deductions.sec80DParents),
          parentsSenior: deductions.sec80DParentsSenior,
        },
      },
      ...(hasHraInputs
        ? {
            hra: {
              basic: amount(hra.basic),
              da: amount(hra.da),
              hraReceived: amount(hra.hraReceived),
              rentPaid: amount(hra.rentPaid),
              metro: hra.metro,
            },
          }
        : {}),
    }

    try {
      setIsCalculating(true)
      const query = new URLSearchParams({
        fy: selectedFinancialYear,
        ownerName,
      })
      const payload = await requestJson(`/api/tax-calculation?${query.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(requestBody),
      })
      setResult(payload)
    } catch (calculationError) {
      const payload = calculationError.payload
      if (payload) {
        setError(payload)
        if (payload.interestSummary) {
          setResult({
            interestSummary: payload.interestSummary,
            provider: { name: payload.provider || 'Free tax API' },
            accountingBasis: payload.accountingBasis || accountingBasis,
            taxableInterestUsed: payload.taxableInterestUsed,
          })
        }
      } else {
        setError({ message: calculationError.message || 'Unable to reach the tax calculation service.' })
      }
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
        {result?.provider?.verified
          ? <span className="pill open">Verified API rules</span>
          : result?.provider && result?.calculation
            ? <span className="pill">Provisional API rules</span>
            : null}
        <button
          type="button"
          className="secondary-btn"
          aria-expanded={isExpanded}
          onClick={() => setIsExpanded((expanded) => !expanded)}
        >
          {isExpanded ? 'Hide calculator' : 'Show calculator'}
        </button>
      </div>

      {isExpanded ? (
        <>
      <form onSubmit={calculate} className="tax-api-form">
        <div className="tax-api-profile-summary">
          <strong>Tax profile from Masters</strong>
          <span>{ownerProfile?.isHuf ? 'HUF' : 'Individual · Age ' + (ownerProfile?.age ?? 'not entered')}</span>
          <span>Residential status: {
            ownerProfile?.residentialStatus === 'resident' ? 'Resident' :
            ownerProfile?.residentialStatus === 'rnor' ? 'Resident but Not Ordinarily Resident' :
            ownerProfile?.residentialStatus === 'non-resident' ? 'Non-Resident' : 'Not selected'
          }</span>
          {!ownerProfile?.residentialStatus || (!ownerProfile?.isHuf && ownerProfile?.age === null) ? (
            <small>Complete the missing details in Masters. Age is required only for an Individual.</small>
          ) : null}
          {ownerProfile && (ownerProfile.isHuf || (ownerProfile.residentialStatus && ownerProfile.residentialStatus !== 'resident')) ? (
            <small>The current free tax calculation service supports Resident Individuals only. The profile is saved, but this taxpayer category or residential status cannot be calculated by this service yet.</small>
          ) : null}
        </div>
        <div className="tax-api-form-grid">
          <label className="field tax-api-field">
            <span>Interest recognition basis</span>
            <select required value={accountingBasis} onChange={(event) => setAccountingBasis(event.target.value)}>
              <option value="">Choose accounting basis</option>
              <option value="accrual">Accrual basis</option>
              <option value="cash">Cash / receipt basis</option>
            </select>
            <small>Choose the method regularly followed for income from other sources.</small>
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
          <p className="tax-api-help">Enter amounts excluding fixed-deposit and other investment interest already tracked by YieldFlow. Portfolio interest is added automatically.</p>
          <div className="tax-api-form-grid">
            <NumericField label="Gross salary income" value={income.salary} onChange={(value) => updateIncome('salary', value)} />
            <NumericField label="Other income" value={income.otherIncome} onChange={(value) => updateIncome('otherIncome', value)} />
            <NumericField label="Savings-account interest" value={income.savingsInterest} onChange={(value) => updateIncome('savingsInterest', value)} />
            <NumericField label="Business / professional income" value={income.businessIncome} onChange={(value) => updateIncome('businessIncome', value)} />
            <NumericField label="Dividend income" value={income.dividendIncome} onChange={(value) => updateIncome('dividendIncome', value)} />
            <NumericField label="Family pension" value={income.familyPension} onChange={(value) => updateIncome('familyPension', value)} />
            <NumericField label="Employer NPS contribution" value={income.employerNps} onChange={(value) => updateIncome('employerNps', value)} />
            <NumericField label="Basic salary plus DA" value={income.basicSalary} onChange={(value) => updateIncome('basicSalary', value)} />
            <NumericField label="Professional tax paid" value={income.professionalTax} onChange={(value) => updateIncome('professionalTax', value)} />
          </div>
        </details>

        <details className="tax-api-input-details">
          <summary>House property and capital gains</summary>
          <div className="tax-api-form-grid">
            <NumericField label="Self-occupied home-loan interest" value={income.houseSelfOccupiedInterest} onChange={(value) => updateIncome('houseSelfOccupiedInterest', value)} />
            <NumericField label="Let-out property annual rent" value={income.houseLetOutAnnualRent} onChange={(value) => updateIncome('houseLetOutAnnualRent', value)} />
            <NumericField label="Let-out property municipal taxes" value={income.houseLetOutMunicipalTaxes} onChange={(value) => updateIncome('houseLetOutMunicipalTaxes', value)} />
            <NumericField label="Let-out property loan interest" value={income.houseLetOutInterest} onChange={(value) => updateIncome('houseLetOutInterest', value)} />
            <NumericField label="Equity STCG" value={income.stcgEquity} onChange={(value) => updateIncome('stcgEquity', value)} />
            <NumericField label="Equity LTCG" value={income.ltcgEquity} onChange={(value) => updateIncome('ltcgEquity', value)} />
            <NumericField label="Other-asset STCG" value={income.stcgOther} onChange={(value) => updateIncome('stcgOther', value)} />
            <NumericField label="Other-asset LTCG" value={income.ltcgOther} onChange={(value) => updateIncome('ltcgOther', value)} />
          </div>
        </details>

        <details className="tax-api-input-details">
          <summary>Old-regime deductions (annual amounts)</summary>
          <div className="tax-api-form-grid">
            <NumericField label="Section 80C" value={deductions.sec80C} onChange={(value) => updateDeduction('sec80C', value)} />
            <NumericField label="Section 80CCD(1B)" value={deductions.sec80CCD1B} onChange={(value) => updateDeduction('sec80CCD1B', value)} />
            <NumericField label="Section 80D — self / family" value={deductions.sec80D} onChange={(value) => updateDeduction('sec80D', value)} />
            <NumericField label="Section 80D — parents" value={deductions.sec80DParents} onChange={(value) => updateDeduction('sec80DParents', value)} />
            <label className="field tax-api-field">
              <span>Parents are senior citizens</span>
              <select value={deductions.sec80DParentsSenior ? 'yes' : 'no'} onChange={(event) => updateDeduction('sec80DParentsSenior', event.target.value === 'yes')}>
                <option value="no">No</option>
                <option value="yes">Yes</option>
              </select>
            </label>
            <NumericField label="Section 80E" value={deductions.sec80E} onChange={(value) => updateDeduction('sec80E', value)} />
            <NumericField label="Section 80DD" value={deductions.sec80DD} onChange={(value) => updateDeduction('sec80DD', value)} />
            <NumericField label="Section 80U" value={deductions.sec80U} onChange={(value) => updateDeduction('sec80U', value)} />
            <NumericField label="Other eligible deductions" value={deductions.other} onChange={(value) => updateDeduction('other', value)} />
          </div>
          <small>Enter only deductions actually eligible and supported by records. The API applies its statutory caps.</small>
          <div className="tax-api-form-grid">
            <NumericField label="HRA — basic salary" value={hra.basic} onChange={(value) => updateHra('basic', value)} />
            <NumericField label="HRA received" value={hra.hraReceived} onChange={(value) => updateHra('hraReceived', value)} />
            <NumericField label="Rent paid" value={hra.rentPaid} onChange={(value) => updateHra('rentPaid', value)} />
            <NumericField label="DA (optional)" value={hra.da} onChange={(value) => updateHra('da', value)} />
            <label className="field tax-api-field">
              <span>HRA metro city (Delhi, Mumbai, Kolkata or Chennai)</span>
              <select value={hra.metro ? 'yes' : 'no'} onChange={(event) => updateHra('metro', event.target.value === 'yes')}>
                <option value="no">Non-metro</option>
                <option value="yes">Metro</option>
              </select>
            </label>
          </div>
        </details>

        <details className="tax-api-input-details">
          <summary>Actual tax credits (not sent to the API)</summary>
          <div className="tax-api-form-grid">
            <NumericField label="Actual TDS paid / credited in rupees" value={actualTds} onChange={setActualTds} hint="Use Form 26AS / AIS or certificates, not a TDS percentage." />
            <NumericField label="Advance tax paid in rupees" value={advanceTax} onChange={setAdvanceTax} />
          </div>
          <small>These figures are used only to show an indicative balance after credits. They are not transmitted to the free API.</small>
        </details>

        <button className="primary-btn" type="submit" disabled={isCalculating || !ownerName || !ownerProfile?.residentialStatus || ownerProfile?.isHuf || ownerProfile?.residentialStatus !== 'resident' || (ownerProfile?.age === null || ownerProfile?.age === undefined || !Number.isInteger(Number(ownerProfile?.age)))}>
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
              <p>{result.accountingBasis === 'cash' ? 'Interest actually paid / received in the selected FY.' : 'Interest accrued in the selected FY, including cumulative deposits maturing later.'} Closed investments are included where relevant.</p>
            </div>
            <strong>{currency(
              result.taxableInterestUsed ??
              (result.accountingBasis === 'cash'
                ? result.interestSummary.totalEstimatedInterestPaid
                : result.interestSummary.totalEstimatedInterestAccrued),
            )}</strong>
          </div>
          <div className="tax-api-summary-meta">
            <span>{result.interestSummary.investmentCount || result.interestSummary.investmentBreakdown?.length || 0} investments included</span>
            <span>{closedCount} closed investments included</span>
            <span>{futureMaturityCount} investments mature after this FY</span>
          </div>
        </section>
      ) : null}

      {taxResult ? (
        <>
          {!result.provider?.verified ? (
            <div className="status-banner warning" role="status">
              <strong>Provisional tax estimate — not verified</strong>
              <p>The external API returned a calculation using rules it has not marked as verified for this FY. Review the result as an experimental estimate only; do not rely on it for filing, payment, or tax decisions.</p>
            </div>
          ) : null}
          <section className="tax-api-results">
          <div className="section-head">
            <div>
              <h4>Tax calculation result</h4>
              <p>{result.provider?.name} · Rules {result.provider?.rulesVersion} · {result.provider?.source}</p>
            </div>
            <strong>{result.calculation.recommended === 'new' ? 'New regime' : 'Old regime'} suggested by API</strong>
          </div>
          <div className="tax-api-regime-grid">
            {taxResult.new ? <RegimeResult title="New tax regime" result={taxResult.new} actualTds={actualTds} advanceTax={advanceTax} /> : null}
            {taxResult.old ? <RegimeResult title="Old tax regime" result={taxResult.old} actualTds={actualTds} advanceTax={advanceTax} /> : null}
          </div>
          <p className="tax-api-disclaimer">
            This is an estimate based on the income and deductions entered. The free API does not accept rupee TDS/TCS or advance-tax credits, so displayed tax is before those credits. TDS percentages are not treated as tax already paid. Verify the result against Form 26AS / AIS and the applicable law before filing.
          </p>
          </section>
        </>
      ) : null}
        </>
      ) : null}
    </section>
  )
}
