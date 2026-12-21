# Night-Shift Vision Lab — Morning Report

> Research demo only, not a medical device. Nothing in this report is a diagnosis or a clinical recommendation.

Shift: 2026-12-20T16:43:05.083Z to 2026-12-20T23:13:05.133Z (390 minutes).

During this 390-minute shift, the team tried 20 experiments on 2026-12-20. The runs produced a mix of errors, missing proposals, and a small set of judged validation results, with mAP50-95 values recorded for four experiments. No champion changed hands, and images still missed remained at 0.

## Experiments

| Experiment | Catalogue entry | Cluster | Outcome | Val mAP50-95 | PR |
| --- | --- | --- | --- | --- | --- |
| exp-1 | loss_weights | false_positives | rejected (error) | n/a | — |
| exp-2 | augment_mosaic | false_positives | rejected (error) | n/a | — |
| exp-3 | augment_mosaic | false_positives | rejected (judge) | 0.5569 | — |
| exp-4 | loss_weights | false_positives | rejected (no_proposal) | n/a | — |
| exp-5 | loss_weights | wrong_class | rejected (judge) | 0.5488 | — |
| exp-6 | imgsz | malignant_40-80_0-1 | rejected (judge) | 0.5572 | — |
| exp-7 | augment_mosaic | false_positives | rejected (no_proposal) | n/a | — |
| exp-8 | loss_weights | wrong_class | rejected (error) | n/a | — |
| exp-9 | augment_copy_paste | malignant_40-80_0-1 | rejected (error) | n/a | — |
| exp-10 | augment_mosaic | wrong_class | rejected (no_proposal) | n/a | — |
| exp-11 | imgsz | malignant_40-80_0-1 | rejected (no_proposal) | n/a | — |
| exp-12 | loss_weights | wrong_class | rejected (no_proposal) | n/a | — |
| exp-13 | augment_geometry | malignant_120-160_2-5 | rejected (judge) | 0.5390 | — |
| exp-14 | augment_mosaic | malignant_40-80_0-1 | rejected (no_proposal) | n/a | — |
| exp-15 | loss_weights | wrong_class | rejected (no_proposal) | n/a | — |
| exp-16 | augment_mosaic | benign_80-120_2-5 | rejected (no_proposal) | n/a | — |
| exp-17 | imgsz | malignant_40-80_0-1 | rejected (no_proposal) | n/a | — |
| exp-18 | loss_weights | wrong_class | rejected (no_proposal) | n/a | — |
| exp-19 | augment_flip | wrong_class | rejected (no_proposal) | n/a | — |
| exp-20 | augment_mixup | wrong_class | rejected (no_proposal) | n/a | — |

## Val mAP50-95 curve

| Experiment | Val mAP50-95 |
| --- | --- |
| exp-1 | n/a |
| exp-2 | n/a |
| exp-3 | 0.5569 |
| exp-4 | n/a |
| exp-5 | 0.5488 |
| exp-6 | 0.5572 |
| exp-7 | n/a |
| exp-8 | n/a |
| exp-9 | n/a |
| exp-10 | n/a |
| exp-11 | n/a |
| exp-12 | n/a |
| exp-13 | 0.5390 |
| exp-14 | n/a |
| exp-15 | n/a |
| exp-16 | n/a |
| exp-17 | n/a |
| exp-18 | n/a |
| exp-19 | n/a |
| exp-20 | n/a |

## Champion vs. baseline (test split)

No champion changed hands tonight; the baseline remains the best known model.

## Images still missed

None recorded.

## Honest failures

Most of the 20 experiments did not make it to a usable result: many were rejected for no proposal, and several others failed with errors. A few runs did reach validation, but they were rejected by the judge and did not improve the standing result. We did not move the champion tonight, so there is still no evidence of a successful change.
