# Model report (Oxfordshire)

Trained on 102,804 sales, 2017-01-03 to 2026-10-30. Prices are adjusted to 2026-12 with the UK HPI (district × property type).

## Holdout (most recent months, not used for training)

| | n | median abs % error | within 10% | within 20% |
|---|---|---|---|---|
| all | 7,397 | 7.2% | 63% | 86% |
| type D | 2,229 | 8.0% | 59% | 82% |
| type S | 2,266 | 6.4% | 68% | 89% |
| type T | 1,917 | 6.2% | 68% | 90% |
| type F | 985 | 9.5% | 52% | 79% |
| Cherwell | 1,786 | 6.7% | 66% | 88% |
| Oxford | 1,088 | 9.0% | 55% | 84% |
| South Oxfordshire | 1,649 | 6.9% | 64% | 85% |
| Vale Of White Horse | 1,615 | 6.6% | 67% | 87% |
| West Oxfordshire | 1,259 | 8.0% | 60% | 84% |
| EPC matched | 7,212 | 7.0% | 64% | 87% |
| no EPC | 185 | 23.1% | 28% | 43% |
| without rate/inflation features | 7,397 | 7.2% | 63% | 87% |
| without police.uk crime features | 7,397 | 7.3% | 63% | 86% |
| without any crime features (incl. IMD crime) | 7,397 | 7.2% | 63% | 86% |

80% interval coverage on holdout: 80% (target 80%)

## 2022–23 rate-shock backtest

trained on sales before Jul 2022, tested on Jul 2022 - Dec 2023

- with rate/inflation features: median abs error 7.8%
- without: 7.6%

## Top features (share of total gain)

- floor_area: 43.7%
- local_price_knn_type: 30.5%
- local_price_per_m2_knn: 3.9%
- leasehold: 3.2%
- log_prev_price_adj: 2.2%
- local_price_knn: 2.1%
- habitable_rooms: 1.7%
- build_year: 0.8%
- property_type: 0.8%
- epc_potential: 0.6%
- epc_score: 0.5%
- dist_centre_km: 0.5%
- crimes_500m_12m: 0.5%
- dist_good_primary_km: 0.4%
- living_env_score: 0.3%
- lon: 0.3%
- listed_within_100m: 0.3%
- dist_good_secondary_km: 0.3%
- dist_fast_station_km: 0.3%
- sale_t: 0.3%
