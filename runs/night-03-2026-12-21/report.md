# Night-Shift Vision Lab — Morning Report

> Research demo only, not a medical device. Nothing in this report is a diagnosis or a clinical recommendation.

Shift: 2026-12-21T07:57:55.070Z to 2026-12-21T14:27:55.066Z (390 minutes).

During this shift, the team tried 50 experiments over 390 minutes. Three runs reached validation and were rejected by the judge, while the rest did not produce proposals. Images still missed: 0.

## Experiments

| Experiment | Catalogue entry | Cluster | Outcome | Val mAP50-95 | PR |
| --- | --- | --- | --- | --- | --- |
| exp-1 | train_longer | wrong_class | rejected (judge) | 0.5523 | — |
| exp-2 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-3 | train_longer | malignant_120-160_5+ | rejected (judge) | 0.5619 | — |
| exp-4 | optimizer_lr | false_positives | rejected (judge) | 0.5522 | — |
| exp-5 | train_longer | malignant_40-80_0-1 | rejected (no_proposal) | n/a | — |
| exp-6 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-7 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-8 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-9 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-10 | train_longer | false_positives | rejected (no_proposal) | n/a | — |
| exp-11 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-12 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-13 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-14 | train_longer | malignant_40-80_0-1 | rejected (no_proposal) | n/a | — |
| exp-15 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-16 | train_longer | false_positives | rejected (no_proposal) | n/a | — |
| exp-17 | train_longer | malignant_40-80_0-1 | rejected (no_proposal) | n/a | — |
| exp-18 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-19 | train_longer | malignant_40-80_0-1 | rejected (no_proposal) | n/a | — |
| exp-20 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-21 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-22 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-23 | train_longer | malignant_40-80_0-1 | rejected (no_proposal) | n/a | — |
| exp-24 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-25 | train_longer | malignant_40-80_0-1 | rejected (no_proposal) | n/a | — |
| exp-26 | train_longer | false_positives | rejected (no_proposal) | n/a | — |
| exp-27 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-28 | train_longer | false_positives | rejected (no_proposal) | n/a | — |
| exp-29 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-30 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-31 | train_longer | false_positives | rejected (no_proposal) | n/a | — |
| exp-32 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-33 | train_longer | false_positives | rejected (no_proposal) | n/a | — |
| exp-34 | train_longer | malignant_40-80_0-1 | rejected (no_proposal) | n/a | — |
| exp-35 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-36 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-37 | optimizer_lr | false_positives | rejected (no_proposal) | n/a | — |
| exp-38 | optimizer_lr | wrong_class | rejected (no_proposal) | n/a | — |
| exp-39 | train_longer | false_positives | rejected (no_proposal) | n/a | — |
| exp-40 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-41 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-42 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-43 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-44 | train_longer | malignant_120-160_5+ | rejected (no_proposal) | n/a | — |
| exp-45 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-46 | train_longer | malignant_40-80_0-1 | rejected (no_proposal) | n/a | — |
| exp-47 | train_longer | wrong_class | rejected (no_proposal) | n/a | — |
| exp-48 | train_longer | false_positives | rejected (no_proposal) | n/a | — |
| exp-49 | train_longer | malignant_40-80_0-1 | rejected (no_proposal) | n/a | — |
| exp-50 | optimizer_lr | false_positives | rejected (no_proposal) | n/a | — |

## Val mAP50-95 curve

| Experiment | Val mAP50-95 |
| --- | --- |
| exp-1 | 0.5523 |
| exp-2 | n/a |
| exp-3 | 0.5619 |
| exp-4 | 0.5522 |
| exp-5 | n/a |
| exp-6 | n/a |
| exp-7 | n/a |
| exp-8 | n/a |
| exp-9 | n/a |
| exp-10 | n/a |
| exp-11 | n/a |
| exp-12 | n/a |
| exp-13 | n/a |
| exp-14 | n/a |
| exp-15 | n/a |
| exp-16 | n/a |
| exp-17 | n/a |
| exp-18 | n/a |
| exp-19 | n/a |
| exp-20 | n/a |
| exp-21 | n/a |
| exp-22 | n/a |
| exp-23 | n/a |
| exp-24 | n/a |
| exp-25 | n/a |
| exp-26 | n/a |
| exp-27 | n/a |
| exp-28 | n/a |
| exp-29 | n/a |
| exp-30 | n/a |
| exp-31 | n/a |
| exp-32 | n/a |
| exp-33 | n/a |
| exp-34 | n/a |
| exp-35 | n/a |
| exp-36 | n/a |
| exp-37 | n/a |
| exp-38 | n/a |
| exp-39 | n/a |
| exp-40 | n/a |
| exp-41 | n/a |
| exp-42 | n/a |
| exp-43 | n/a |
| exp-44 | n/a |
| exp-45 | n/a |
| exp-46 | n/a |
| exp-47 | n/a |
| exp-48 | n/a |
| exp-49 | n/a |
| exp-50 | n/a |

## Champion vs. baseline (test split)

No champion changed hands tonight; the baseline remains the best known model.

## Images still missed

None recorded.

## Honest failures

Most of the 50 experiments were rejected because no proposal was produced, so there were very few runs that made it far enough to be scored. The scored runs were also rejected by the judge, with val mAP50-95 in the low 0.55 to 0.56 range. No champion changed hands tonight.
