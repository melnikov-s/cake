import DictationProtocol
import Foundation

private struct RollingTestFailure: Error { let message: String }
private func check(_ value: Bool, _ message: String) throws {
  if !value { throw RollingTestFailure(message: message) }
}
private func word(_ text: String, _ start: Double, _ end: Double) -> RecognizedWord {
  RecognizedWord(text: text, startSample: Int(start * 16_000), endSample: Int(end * 16_000))
}
private func audio(_ seconds: Int) -> [Float] { [Float](repeating: 0.1, count: seconds * 16_000) }

/// A word or two alone can be invented. They are only as certain as the least certain of them.
func doubtfulWordsTests() throws {
  var transcript = RollingTranscript()
  try check(transcript.doubtful == nil, "Nothing heard is nothing to doubt")
  try transcript.append([Float](repeating: 0.1, count: 8_000))
  let sure = RecognizedWord(text: "Yeah", startSample: 0, endSample: 4_000, confidence: 0.9)
  let unsure = RecognizedWord(text: "okay.", startSample: 4_000, endSample: 8_000, confidence: 0.2)
  transcript.update([sure, unsure])
  try check(transcript.doubtful?.confidence == 0.2, "The least certain word decides")
  try check(transcript.doubtful?.audio.count == 8_000, "All of their sound is examined")
  // The recognizer can hear nothing in the last pass and keep the words from before.
  transcript.update([], endpoint: true)
  try check(transcript.doubtful?.confidence == 0.2, "Kept words keep their confidence")
  transcript.update([sure, unsure, sure, unsure])
  try check(transcript.doubtful == nil, "A sentence is not doubted")
}

func rollingTranscriptTests() throws {
  // A new hypothesis replaces the passage, including old false punctuation and capitalization.
  var passage = RollingTranscript()
  try passage.append(audio(3))
  passage.update([word("Is", 0, 0.4), word("this", 0.4, 0.8), word("correct?", 0.8, 1.5)])
  let beforePause = passage.text
  passage.update([word("Is", 0, 0.4), word("this", 0.4, 0.8), word("correct?", 0.8, 1.5)])
  try check(
    passage.text == beforePause, "A pause neither adds words nor seals the recent hypothesis")
  try passage.append(audio(2))
  passage.update([
    word("Is", 0, 0.4), word("this", 0.4, 0.8), word("correct", 0.8, 1.5),
    word("for", 3, 3.4), word("streaming?", 3.4, 4),
  ])
  try check(
    passage.text == "Is this correct for streaming?",
    "Resumed speech can remove an earlier question mark")
  passage.update([word("Is", 0, 0.4), word("this", 0.4, 0.8), word("correct", 0.8, 1.5)])
  try check(passage.text == "Is this correct", "Hypotheses can also retract provisional words")
  passage.update([], endpoint: true)
  try check(passage.text == "Is this correct", "An empty endpoint decode does not erase a passage")
  passage.update([word("Is", 0, 0.4), word("this", 0.4, 0.8), word("correct?", 0.8, 1.5)], endpoint: true)
  try check(passage.text == "Is this correct?", "A nonempty endpoint can still revise the passage")

  // Confidence/agreement in the words alone does not settle punctuation. Future context matters.
  var agreement = RollingTranscript()
  try agreement.append(audio(10))
  let punctuated = [word("Look", 0, 1), word("here.", 1, 2), word("Next", 8, 9)]
  agreement.update(punctuated)
  agreement.update([word("Look", 0, 1), word("here", 1, 2), word("next", 8, 9)])
  agreement.update([word("Look", 0, 1), word("here,", 1, 2), word("next", 8, 9)])
  try check(agreement.text == "Look here, next", "Disagreeing punctuation must remain revisable")
  try check(
    agreement.audio.count > 8 * 16_000, "Unsettled punctuation retains its acoustic context")

  var recent = RollingTranscript()
  try recent.append(audio(5))
  let recentGuess = [word("Look", 0, 1), word("here.", 1, 2), word("Next", 3, 4)]
  recent.update(recentGuess)
  recent.update(recentGuess)
  recent.update([word("Look", 0, 1), word("here", 1, 2), word("Next", 3, 4)])
  try check(
    recent.text == "Look here Next",
    "Repeated short-window guesses cannot prematurely freeze punctuation")

  // Left overlap anchors a stable prefix by text AND time. Spoken repetitions are not deduplicated.
  var overlap = RollingTranscript()
  try overlap.append(audio(14))
  let repeated = [word("Go", 0, 1), word("now", 3, 4), word("now", 9, 10), word("please.", 10, 11)]
  overlap.update(repeated)
  overlap.update(repeated)
  try check(overlap.startSample > 0, "Stable old audio is trimmed, retaining left context")
  overlap.update([word("Now", 3.1, 4.1), word("now", 9, 10), word("please!", 10, 11)])
  try check(
    overlap.text == "Go now now please!",
    "Overlap is emitted once while genuine repeated words survive")
  overlap.update([word("now", 9, 10), word("please?", 10, 11)])
  try check(
    overlap.text == "Go now now please?",
    "A missing overlap anchor uses acoustic timing without dropping the next word")

  // Window pressure does not require a sentence ending or unlimited audio retention.
  var bounded = RollingTranscript()
  for second in 0..<160 {
    try bounded.append(audio(1))
    let first = bounded.startSample / 16_000
    let hypothesis = (first...second).map { word("word\($0)", Double($0), Double($0) + 0.8) }
    bounded.update(hypothesis, atCapacity: bounded.remainingSamples == 0)
    try check(
      bounded.audio.count <= RollingTranscript.maximumSamples,
      "Long speech has a bounded audio window")
  }
  try check(
    bounded.text == (0..<160).map { "word\($0)" }.joined(separator: " "),
    "Rolling seams neither duplicate nor drop words during long continuous speech")

  var pressure = RollingTranscript()
  try pressure.append(audio(14))
  pressure.update([word("Old", 0, 1), word("guess", 2, 3), word("tail", 12, 13)])
  pressure.update(
    [word("Better", 0, 1), word("guess", 2, 3), word("tail", 12, 13)], atCapacity: true)
  try check(
    pressure.remainingSamples > 0, "Budget pressure advances even when an old prefix never agrees")
  pressure.update([word("revised", 12, 13)])
  try check(
    pressure.text == "Better guess revised", "Budget pressure preserves a revisable recent tail")

  var unrecognized = RollingTranscript()
  try unrecognized.append(audio(14))
  unrecognized.update([], atCapacity: true)
  try check(
    unrecognized.remainingSamples > 0 && unrecognized.text.isEmpty,
    "Unrecognized audio cannot fill the buffer or invent text")

  // Two words at the start and nothing recognized after them must not block the window.
  var stuck = RollingTranscript()
  try stuck.append(audio(14))
  let opening = [word("Not", 1, 1.5), word("caring.", 1.9, 2.4)]
  stuck.update(opening)
  stuck.update(opening, atCapacity: true)
  try check(
    stuck.remainingSamples > 0 && stuck.text == "Not caring.",
    "A full window with only early words advances and keeps them")

  // Filtered recognition: a decode that skips a phrase doesn't erase it.
  let phrase = [word("Do", 0, 0.3), word("you", 0.3, 0.6), word("hear?", 0.6, 1)]
  let later = [word("In", 1, 2.4), word("silence", 2.4, 3)]
  for restores in [false, true] {
    var skipped = RollingTranscript()
    try skipped.append(audio(2))
    skipped.update(phrase, restoresLostWords: restores)
    try skipped.append(audio(2))
    skipped.update(later, restoresLostWords: restores)
    try check(
      skipped.text == (restores ? "Do you hear? In silence" : "In silence"),
      "A skipped phrase returns only where that is asked for")
    guard restores else { continue }
    skipped.update(
      [word("Did", 0, 0.3), word("she", 0.3, 0.6), word("hear?", 0.6, 1)] + later,
      restoresLostWords: true)
    try check(skipped.text == "Did she hear? In silence", "Other words in its place replace it")
    skipped.update([], endpoint: true, restoresLostWords: true)
    try check(skipped.text == "Did she hear? In silence", "An empty endpoint decode erases nothing")
  }
  var withdrawn = RollingTranscript()
  try withdrawn.append(audio(1))
  withdrawn.update(
    phrase + [word("another", 1.1, 1.5), word("voice", 1.5, 1.8), word("here", 1.8, 2)],
    restoresLostWords: true)
  withdrawn.update([], endpoint: true, restoresLostWords: true)
  try check(
    withdrawn.text == "Do you hear?", "Words from audio that was withdrawn don't return")

  // A decode that hears nothing after some point is completed by reading only the rest.
  var deaf = RollingTranscript()
  try deaf.append(audio(5))
  deaf.update(phrase, restoresLostWords: true)
  try check(deaf.recognizedEnd(with: []) == 16_000, "Words a decode lost still count as recognized")
  let completed = deaf.completing([], with: [word("hear?", 1, 1.2), word("me", 1.2, 2)])
  try check(completed.map(\.text) == ["me"], "The last word is not heard twice")
  try check(
    deaf.completing(phrase, with: later).count == phrase.count + later.count, "Other words are added")

  let reset = RollingTranscript()
  try check(
    reset.audio.isEmpty && reset.text.isEmpty,
    "A new recognition generation has no prior audio or words")
}
