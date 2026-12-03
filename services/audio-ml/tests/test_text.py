from app.text import normalize, phrase_match_score, word_error_rate

PHRASE = "I am the speaker and I consent to having my voice preserved. Harbor lantern maple violet."


def test_normalize_strips_case_punctuation_and_contractions():
    assert normalize("I'm here, OK? Café 3!") == ["i", "am", "here", "ok", "cafe", "three"]


def test_exact_and_punctuation_variants_score_one():
    assert phrase_match_score(PHRASE, PHRASE) == 1.0
    assert phrase_match_score(PHRASE, "i am the speaker, and i consent to having my voice preserved harbor lantern maple violet") == 1.0


def test_one_missing_random_word_costs_one_word():
    words = len(normalize(PHRASE))
    score = phrase_match_score(PHRASE, PHRASE.replace("maple ", ""))
    assert abs(score - (1 - 1 / words)) < 1e-9


def test_replayed_fixed_statement_without_random_words_fails_a_high_threshold():
    replay = "I am the speaker and I consent to having my voice preserved."
    assert phrase_match_score(PHRASE, replay) < 0.8


def test_unrelated_sentence_scores_near_zero():
    assert phrase_match_score(PHRASE, "Happy birthday sweetheart, I love you so much") < 0.2


def test_word_error_rate_edge_cases():
    assert word_error_rate([], []) == 0.0
    assert word_error_rate([], ["a"]) == 1.0
    assert word_error_rate(["a", "b"], ["a", "x", "b"]) == 0.5
