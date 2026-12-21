# Model report (Oxfordshire)

Trained on 102,804 sales, 2017-01-03 to 2026-10-30. Prices are adjusted to 2026-12 with the UK HPI (district × property type).

## Holdout (most recent months, not used for training)

| | n | median abs % error | within 10% | within 20% |
|---|---|---|---|---|
| all | 7,397 | 6.3% | 68% | 89% |
| type D | 2,229 | 6.9% | 63% | 86% |
| type S | 2,266 | 5.8% | 72% | 91% |
| type T | 1,917 | 5.4% | 74% | 92% |
| type F | 985 | 8.1% | 59% | 85% |
| Cherwell | 1,786 | 5.8% | 71% | 89% |
| Oxford | 1,088 | 8.0% | 62% | 88% |
| South Oxfordshire | 1,649 | 5.9% | 69% | 88% |
| Vale Of White Horse | 1,615 | 5.9% | 70% | 91% |
| West Oxfordshire | 1,259 | 6.7% | 66% | 88% |
| EPC matched | 7,212 | 6.1% | 69% | 90% |
| no EPC | 185 | 16.6% | 31% | 57% |
| without rate/inflation features | 7,397 | 6.3% | 68% | 89% |
| without police.uk crime features | 7,397 | 6.4% | 68% | 89% |
| without any crime features (incl. IMD crime) | 7,397 | 6.4% | 68% | 89% |

### By segment (bias: median of predicted / sold − 1)

| | n | median abs % error | within 10% | bias |
|---|---|---|---|---|
| has a previous sale | 5,699 | 5.8% | 71% | +0.4% |
| no previous sale | 1,698 | 8.1% | 57% | +1.2% |
| no floor area (no EPC) | 185 | 16.6% | 31% | -2.4% |
| sold under £250k | 834 | 8.6% | 55% | +3.1% |
| £250k–£600k | 5,020 | 5.4% | 75% | +0.9% |
| £600k–£1m | 1,168 | 8.1% | 59% | -2.1% |
| £1m and over | 375 | 12.7% | 39% | -8.2% |

80% interval coverage on holdout: 81% (target 80%)

## 2022–23 rate-shock backtest

trained on sales before Jul 2022, tested on Jul 2022 - Dec 2023

- with rate/inflation features: median abs error 6.4%
- without: 6.4%

## Top features (share of total gain)

- pc_type_price: 47.8%
- floor_area: 11.2%
- street_type_price: 9.0%
- knn_type_wd: 4.1%
- prev_price_ref: 4.0%
- area_max: 3.4%
- local_price_per_m2_knn: 1.4%
- pc_price: 1.1%
- knn_type_m2: 1.1%
- pc_m2: 0.9%
- knn5_type: 0.9%
- years_since_prev: 0.8%
- log_prev_price_adj: 0.7%
- leasehold: 0.6%
- area_min: 0.5%
- sector_m2: 0.5%
- local_price_knn_type: 0.5%
- epc_age: 0.4%
- street_m2: 0.4%
- heated_rooms: 0.4%
