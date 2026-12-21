# Model report (Oxfordshire)

Trained on 102,804 sales, 2017-01-03 to 2026-10-30. Prices are adjusted to 2026-12 with the UK HPI (district × property type).

## Holdout (most recent months, not used for training)

| | n | median abs % error | within 10% | within 20% |
|---|---|---|---|---|
| all | 7,397 | 7.2% | 63% | 87% |
| type D | 2,229 | 7.7% | 61% | 84% |
| type S | 2,266 | 6.7% | 66% | 90% |
| type T | 1,917 | 6.4% | 68% | 92% |
| type F | 985 | 9.4% | 53% | 81% |
| Cherwell | 1,786 | 6.6% | 66% | 88% |
| Oxford | 1,088 | 8.5% | 57% | 86% |
| South Oxfordshire | 1,649 | 7.1% | 64% | 86% |
| Vale Of White Horse | 1,615 | 6.8% | 66% | 88% |
| West Oxfordshire | 1,259 | 7.8% | 61% | 87% |
| EPC matched | 7,212 | 7.1% | 64% | 88% |
| no EPC | 185 | 19.2% | 30% | 52% |
| without rate/inflation features | 7,397 | 7.2% | 63% | 87% |
| without police.uk crime features | 7,397 | 7.2% | 63% | 87% |
| without any crime features (incl. IMD crime) | 7,397 | 7.2% | 63% | 87% |

80% interval coverage on holdout: 81% (target 80%)

## 2022–23 rate-shock backtest

trained on sales before Jul 2022, tested on Jul 2022 - Dec 2023

- with rate/inflation features: median abs error 7.8%
- without: 7.7%

## Top features (share of total gain)

- floor_area: 46.9%
- local_price_knn_type: 16.8%
- log_prev_price_adj: 9.8%
- leasehold: 8.2%
- local_price_per_m2_knn: 3.7%
- local_price_knn: 1.9%
- habitable_rooms: 1.2%
- property_type: 0.9%
- years_since_prev: 0.7%
- build_year: 0.6%
- epc_potential: 0.5%
- epc_score: 0.5%
- dist_centre_km: 0.4%
- living_env_score: 0.3%
- sale_t: 0.3%
- crimes_500m_12m: 0.3%
- lon: 0.3%
- dist_good_primary_km: 0.3%
- rot_a: 0.3%
- education_score: 0.3%
