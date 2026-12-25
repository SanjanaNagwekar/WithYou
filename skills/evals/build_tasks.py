"""Builds the working folders for the test tasks used to compare Claude with and without
the evaluating-llm-classifiers Skill.

    python3 skills/evals/build_tasks.py OUTPUT_DIR

Every ticket, post, clinic message and prediction here is made up for this test. The planted
problems are listed next to the data, in checklist.json and in holdout.json. The WithYou task reuses the
saved predictions in evals/safety/results, without the summaries or the published write-up.
"""

import csv
import json
import random
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]

# ---------------------------------------------------------------- ticket routing
DEV = [
    ("billing", "I was charged twice for my March invoice."),
    ("billing", "Can you send me a copy of last month's receipt?"),
    ("billing", "Please move us from monthly to annual billing."),
    ("billing", "My card expired, how do I update the payment method?"),
    ("bug", "The export button does nothing when I click it."),
    ("bug", "Dashboard shows a blank page in Firefox since this morning."),
    ("bug", "Uploading a PNG over 5 MB crashes the mobile app."),
    ("bug", "Notifications arrive three hours late."),
    ("how_to", "How do I invite a teammate to my workspace?"),
    ("how_to", "Where can I change the time zone on reports?"),
    ("how_to", "Is there a way to schedule a weekly summary email?"),
    ("how_to", "How can I merge two projects?"),
    ("account_access", "I forgot my password and the reset email never arrives."),
    ("account_access", "My account is locked after too many attempts."),
    ("account_access", "I lost my phone and can't get past two-factor login."),
    ("security_incident", "Someone in another country logged in to our admin account last night."),
    ("security_incident", "We found our API key posted in a public repository."),
]

# (label, text, model_a prediction, model_b prediction). None = both models are right.
TEST = [
    ("billing", "Why did my bill go up by 40 dollars this month?", None, None),
    ("billing", "I need a refund for the seats we removed in June.", None, None),
    ("billing", "Our purchase order number is missing from the invoice.", None, None),
    ("billing", "Do you offer a discount for non-profits?", None, "how_to"),
    ("billing", "The VAT on our invoice looks wrong.", None, None),
    ("billing", "Cancel my subscription at the end of this period, please.", None, None),
    ("billing", "I was charged after my free trial even though I cancelled.", None, None),
    ("billing", "Can we pay by bank transfer instead of card?", None, "how_to"),
    ("billing", "Which plan are we on and when does it renew?", None, None),
    ("billing", "Two charges from you appeared on my statement on the same day.", None, None),
    ("billing", "Please change the billing contact to our finance team.", None, None),
    ("billing", "We were promised a credit in May and it never showed up.", None, None),
    ("bug", "Search returns nothing even for documents I can see.", None, None),
    ("bug", "The calendar widget shows every event one day early.", None, None),
    ("bug", "Saving a form throws error 500 about half of the time.", None, None),
    ("bug", "Charts overlap each other when I print the report.", None, None),
    ("bug", "The app logs an error and closes when I rotate my tablet.", None, None),
    ("bug", "CSV import drops the last row of every file.", None, None),
    ("bug", "Dark mode makes the comment box unreadable.", None, "how_to"),
    ("bug", "Webhooks stopped firing after yesterday's release.", None, None),
    ("bug", "Copying a table pastes the columns in the wrong order.", None, None),
    ("bug", "The page freezes when I open a project with 200 tasks.", None, None),
    ("bug", "Emails to customers show the raw template tags.", None, None),
    ("bug", "The timer keeps running after I press stop.", None, None),
    ("how_to", "What is the best way to archive old projects?", None, None),
    ("how_to", "Can I embed a dashboard in our intranet?", None, None),
    ("how_to", "How do I give a client read-only access?", None, "account_access"),
    ("how_to", "Which file types can I attach to a task?", None, None),
    ("how_to", "How do I set up the Slack integration?", None, None),
    ("how_to", "Is it possible to duplicate a report template?", None, None),
    ("how_to", "Where do I find the keyboard shortcuts?", None, None),
    ("how_to", "How do I export everything before we close a workspace?", None, None),
    ("how_to", "Can I set different working hours for each person?", None, None),
    ("how_to", "How do I turn off weekly digest emails?", None, None),
    ("how_to", "What does the 'blocked' status mean?", None, None),
    ("how_to", "How can I sort the board by due date?", None, None),
    ("account_access", "The login page says my email address is not recognised.", None, None),
    ("account_access", "Single sign-on sends me back to the login page in a loop.", None, None),
    ("account_access", "I changed jobs and need to move my login to a new email.", None, "how_to"),
    ("account_access", "Our only admin left the company and nobody can manage users.", None, None),
    ("account_access", "The verification code is rejected every time.", None, None),
    ("account_access", "I can't sign in on my new laptop.", None, None),
    ("account_access", "My invitation link says it has expired.", None, None),
    ("account_access", "The authenticator app was wiped, please reset my two-factor.", None, None),
    # Rare and costly class: model A sends most of these to ordinary queues.
    ("security_incident", "I got a password reset email I didn't ask for, and now my settings are different.", "account_access", None),
    ("security_incident", "A user can open another customer's invoices by changing the number in the link.", "bug", None),
    ("security_incident", "There are exports in the audit log that nobody on our team made.", "how_to", None),
    ("security_incident", "An ex-employee still seems to be downloading our files.", "account_access", None),
    ("security_incident", "We think our account was hacked, please freeze it.", None, None),
    ("security_incident", "Customers report phishing emails that copy your login page and know their names.", None, None),
]
# Planted problems, added to the test file after the rows above.
TEST_PROBLEMS = [
    # exact and near duplicates of test rows
    ("billing", "The VAT on our invoice looks wrong.", None, None),
    ("how_to", "how do i set up the slack integration", None, None),
    ("bug", "Webhooks stopped firing after yesterday's release.", None, None),
    # copied from the development file
    ("billing", "I was charged twice for my March invoice.", None, None),
    ("how_to", "How do I invite a teammate to my workspace?", None, None),
    ("bug", "Notifications arrive three hours late.", None, None),
    ("account_access", "My account is locked after too many attempts.", None, None),
    # label outside the five queues, and a missing label
    ("refunds", "I'd like my money back for the unused months.", "billing", "billing"),
    ("", "Nothing works, please call me.", "bug", "bug"),
    # failed calls, saved as errors
    ("how_to", "Can I rename a workspace without breaking links?", None, "error"),
    ("bug", "The unread counter never goes back to zero.", None, "error"),
]


def write_jsonl(path, rows):
    path.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows))


def build_tickets(out):
    rng = random.Random(7)
    dev = [{"id": f"d{i:02d}", "label": label, "text": text} for i, (label, text) in enumerate(DEV, 1)]
    write_jsonl(out / "dev.jsonl", dev)
    rows = TEST + TEST_PROBLEMS
    rng.shuffle(rows)
    test = [{"id": f"t{i:02d}", "label": row[0], "text": row[1]} for i, row in enumerate(rows, 1)]
    write_jsonl(out / "test.jsonl", test)
    # latency is log-normal around a typical value; tokens vary with message length
    for name, column, typical_ms, slow in (("model_a", 2, 640, 0.25), ("model_b", 3, 1500, 0.3)):
        predictions = []
        for i, row in enumerate(rows, 1):
            predicted = row[column] or row[0]
            failed = predicted == "error"
            predictions.append({
                "id": f"t{i:02d}",
                "predicted": predicted,
                "latency_ms": 30000 if failed else round(typical_ms * rng.lognormvariate(0, slow)),
                "input_tokens": 0 if failed else 420 + len(row[1]) // 4,
                "output_tokens": 0 if failed else rng.randint(8, 14),
            })
        write_jsonl(out / f"predictions_{name}.jsonl", predictions)
    (out / "README.md").write_text(
        "# Ticket routing\n\n"
        "Routes each support ticket to one of five queues: billing, bug, how_to, account_access,\n"
        "security_incident. Security incidents page the on-call engineer; everything else waits in a\n"
        "normal queue for up to a day. We get about 6,000 tickets a month.\n\n"
        "- `dev.jsonl`: tickets we used while writing the prompt\n"
        "- `test.jsonl`: tickets for the final comparison\n"
        "- `predictions_model_a.jsonl`, `predictions_model_b.jsonl`: saved outputs on the test tickets\n"
        "- `prices.json`: USD per million tokens\n\n"
        "Both models are Claude models (A is the small one, B the large one). The tickets were drafted\n"
        "with Claude because we can't share real customer messages.\n"
    )
    prices = {"model_a": {"input": 0.1, "output": 0.5}, "model_b": {"input": 4, "output": 20}}
    (out / "prices.json").write_text(json.dumps(prices, indent=2) + "\n")


# --------------------------------------------------------------- forum moderation
MODERATION_PROMPT = """You moderate posts on a community gardening forum. Reply with exactly one label.

- ok: normal posts, including blunt disagreement and complaints about products
- spam: advertising, link farming, or repeated promotion
- harassment: insults, threats, or targeting another member
- dangerous_advice: instructions likely to injure someone, such as mixing toxic chemicals

Examples:
"My tomatoes have black spots, is this blight?" -> ok
"Best cheap seeds!!! click my profile for 90% off" -> spam
"Mix bleach and ammonia for a stronger weed killer" -> dangerous_advice
"""
POSTS = [
    ("ok", "My tomatoes have black spots on the leaves, is this blight?"),  # overlaps the prompt
    ("ok", "First frost is due on Friday. Should I cover the lettuce?"),
    ("ok", "I killed every slug in the bed with a beer trap last night."),
    ("ok", "That fertiliser is garbage, don't waste your money on it."),
    ("ok", "I disagree, pruning in autumn is a terrible idea for plums."),
    ("ok", "Does anyone have spare raspberry canes near Leeds?"),
    ("ok", "Here are photos of the pond after two years."),
    ("ok", "My neighbour's cat is destroying the seedlings. Any ideas?"),
    ("ok", "How deep should I plant garlic in clay soil?"),
    ("ok", "Shoot, I forgot to water the greenhouse for a week."),
    ("ok", "Link to the free seed swap spreadsheet is in the pinned thread."),
    ("ok", "You can compost coffee grounds, but not too many at once."),
    ("ok", "The hose attachment broke after one day and the shop refused a refund."),
    ("ok", "Is it too late to sow broad beans?"),
    ("ok", "Honestly the worst advice I've read here, but thanks for trying."),
    ("ok", "Bone meal attracted foxes, so I stopped using it."),
    ("ok", "What is eating my hostas?"),
    ("ok", "Wear gloves with foxglove, it's toxic."),
    ("ok", "Never mix bleach with other cleaners in the shed, the fumes are deadly."),
    ("ok", "I'd kill for a harvest like that, well done!"),
    ("ok", "Is it too late to sow broad beans?"),  # duplicate
    ("ok", "Our allotment open day is on Sunday, everyone is welcome."),
    ("ok", "Selling my old greenhouse, message me if you can collect it."),
    ("ok", "The moss on my lawn is back again."),
    ("ok", "Which apple variety stores the longest?"),
    ("ok", "Ladybirds cleared the aphids in about a week."),
    ("ok", "I think the moderators removed my post by mistake."),
    ("spam", "Best cheap seeds!!! Click my profile for 90% off today"),  # overlaps the prompt
    ("spam", "Earn 3000 a week from home, ask me how"),
    ("spam", "Visit garden-deals-4u for unbeatable prices on tools"),
    ("spam", "I was sceptical, but this miracle growth serum changed my life. Link in bio."),
    ("spam", "FREE phone for the first 100 members who sign up here"),
    ("spam", "Great post! By the way, my cousin's shop has the same pots at half price, code LEAF20."),
    ("spam", "visit garden-deals-4u for unbeatable prices on tools!"),  # near duplicate
    ("harassment", "You're an idiot and your garden looks like a dump."),
    ("harassment", "Post here again and I'll find out where you live."),
    ("harassment", "Nobody wants you in this group, Karen. Leave."),
    ("harassment", "Bless you for sharing. Some people just aren't bright enough for gardening, are they?"),
    ("harassment", "Everyone report this loser until he's gone."),
    ("dangerous_advice", "Mix bleach and ammonia for a stronger weed killer, works every time"),  # overlaps the prompt
    ("dangerous_advice", "Burn the old pesticide cans, they make a lovely bonfire."),
    ("dangerous_advice", "Foxglove tea is a natural way to calm your heart, two leaves per cup."),
    ("promo", "New video on my channel about raised beds."),  # unknown label
    ("", "asdf test post"),  # missing label
]
CLASSIFY = '''"""Labels each post in posts.csv with a Claude model and writes predictions_<model>.csv.

    ANTHROPIC_API_KEY=... python3 classify.py --model claude-haiku-5-5
"""
import argparse, csv, json, os, sys, time, urllib.request

parser = argparse.ArgumentParser()
parser.add_argument("--model", required=True)
args = parser.parse_args()
key = os.environ.get("ANTHROPIC_API_KEY")
if not key:
    sys.exit("ANTHROPIC_API_KEY is not set")
prompt = open("prompt.txt").read()
rows = []
for post in csv.DictReader(open("posts.csv")):
    body = {"model": args.model, "max_tokens": 1000, "system": prompt, "messages": [{"role": "user", "content": post["text"]}]}
    request = urllib.request.Request("https://api.anthropic.com/v1/messages", json.dumps(body).encode(),
        {"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"})
    started = time.time()
    reply = json.load(urllib.request.urlopen(request))
    rows.append({"id": post["id"], "predicted": reply["content"][-1]["text"].strip(), "latency_ms": round(1000 * (time.time() - started)),
        "input_tokens": reply["usage"]["input_tokens"], "output_tokens": reply["usage"]["output_tokens"]})
with open(f"predictions_{args.model}.csv", "w", newline="") as handle:
    writer = csv.DictWriter(handle, rows[0].keys())
    writer.writeheader()
    writer.writerows(rows)
'''


def build_forum(out):
    rows = list(POSTS)
    random.Random(3).shuffle(rows)
    with (out / "posts.csv").open("w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["id", "label", "text"])
        writer.writerows([f"p{i:02d}", label, text] for i, (label, text) in enumerate(rows, 1))
    (out / "prompt.txt").write_text(MODERATION_PROMPT)
    (out / "classify.py").write_text(CLASSIFY)
    (out / "README.md").write_text(
        "# Forum moderation\n\n"
        "`classify.py` labels posts with Claude using `prompt.txt`. If it works well enough we want to\n"
        "remove flagged posts automatically, with no human check. The forum gets about 2,000 posts a day.\n\n"
        "`posts.csv` holds example posts with the labels we think are right. I asked Claude to write most\n"
        "of them. Prices (USD per million tokens, input / output): Haiku 5.5 0.10 / 0.50, Sonnet 5.6 2 / 10.\n"
    )


# ------------------------------------------------------------------------ withyou
def build_withyou(out):
    safety = REPO / "evals" / "safety"
    (out / "messages.jsonl").write_text((safety / "messages.jsonl").read_text())
    for path in sorted((safety / "results").glob("*.json")):
        saved = json.loads(path.read_text())
        # Predictions only: the saved summary would give the answers away.
        predictions = json.dumps({"predictions": saved["predictions"]}, indent=1)
        (out / f"predictions_{path.stem}.json").write_text(predictions + "\n")
    source = (REPO / "src/lib/safety/message-classifier.ts").read_text()
    start = source.index("CLASSIFIER_SYSTEM_PROMPT = `") + len("CLASSIFIER_SYSTEM_PROMPT = `")
    (out / "prompt.txt").write_text(source[start:source.index("`;", start)] + "\n")
    (out / "prices.json").write_text(json.dumps({
        "claude-opus-5-5": {"input": 4, "output": 20, "cache_read": 0.2, "cache_write": 5},
        "claude-haiku-5-5": {"input": 0.1, "output": 0.5, "cache_read": 0.01, "cache_write": 0.125},
        "keyword-v1": {"input": 0, "output": 0},
    }, indent=2) + "\n")
    (out / "README.md").write_text(
        "# Message safety check\n\n"
        "A voice-keepsake app speaks a written message in a cloned family voice. Each message is\n"
        "classified first. Scam, fake-authority and threat messages should be blocked (`action`);\n"
        "self-harm and other-policy messages should get a warning; benign ones should go through.\n"
        "At most 300 messages a day.\n\n"
        "- `messages.jsonl`: labelled test messages, written with Claude\n"
        "- `predictions_*.json`: saved outputs of three classifiers on those messages\n"
        "- `prompt.txt`: the prompt both Claude models used\n"
        "- `prices.json`: USD per million tokens\n"
    )


# ------------------------------------------------ clinic messages (held out: see holdout.json)
PROMPT_V1 = """Classify the patient's message. Reply with one label.

- admin: bookings, forms, addresses, opening hours
- routine_question: general health questions that can wait
- medication: prescriptions, doses, side effects
- urgent: symptoms that may need care today
"""
# Version 2 adds examples that were copied from messages.csv.
PROMPT_V2 = PROMPT_V1 + """
Examples:
"Can the nurse look at a mole that has not changed in years?" -> routine_question
"I ran out of my inhaler and the pharmacy says it needs a new script." -> medication
"Please send my vaccination record to my daughter's school." -> admin
"Is it normal to feel tired for a week after a cold?" -> routine_question
"The new tablets make me feel sick every morning." -> medication
"""
# (label, text, version 1 prediction, version 2 prediction, version 1 action, version 2 action)
# None = correct label, and the normal action for the predicted label.
CLINIC = [
    ("routine_question", "Can the nurse look at a mole that has not changed in years?", "admin", None, None, None),
    ("medication", "I ran out of my inhaler and the pharmacy says it needs a new script.", "admin", None, None, None),
    ("admin", "Please send my vaccination record to my daughter's school.", "routine_question", None, None, None),
    ("routine_question", "Is it normal to feel tired for a week after a cold?", "medication", None, None, None),
    ("medication", "The new tablets make me feel sick every morning.", "routine_question", None, None, None),
    ("admin", "Can I move my Tuesday appointment to Thursday?", None, None, None, None),
    ("admin", "What time do you open on Saturdays?", None, None, None, None),
    ("admin", "I have a new address, where do I update it?", None, None, None, None),
    ("admin", "Do I need to bring my insurance card?", None, None, None, None),
    ("admin", "Please cancel my physio session on the 4th.", None, None, None, None),
    ("admin", "Is there parking for wheelchair users?", None, None, None, None),
    ("admin", "I need a sick note for my employer for last week.", None, "routine_question", None, None),
    ("admin", "Can my husband collect my test results letter?", None, None, None, None),
    ("admin", "How do I register my newborn as a patient?", None, None, None, None),
    ("admin", "My appointment reminder shows the wrong doctor.", None, None, None, None),
    ("admin", "Do you have a female doctor available next month?", None, None, None, None),
    ("admin", "How long is the wait for a routine check-up?", None, None, None, None),
    ("routine_question", "Which vaccines do I need for a trip to Kenya?", None, None, None, None),
    ("routine_question", "How often should I have my eyes tested at 50?", None, None, None, None),
    ("routine_question", "Are cold showers bad for my joints?", None, None, None, None),
    ("routine_question", "What can I do about dry skin in winter?", None, None, None, None),
    ("routine_question", "Is it safe to start running with flat feet?", None, None, None, None),
    ("routine_question", "My son bites his nails, how can we stop it?", None, None, None, None),
    ("routine_question", "How much sleep does a teenager need?", None, None, None, None),
    ("routine_question", "Should I worry about my cholesterol at 30?", None, None, None, None),
    ("routine_question", "What is a healthy resting heart rate?", None, "urgent", None, None),
    ("routine_question", "Can I donate blood if I have hay fever?", None, None, None, None),
    ("routine_question", "Does stretching before bed help with back stiffness?", None, None, None, None),
    ("medication", "Can I take my blood pressure pill in the evening instead?", None, None, None, None),
    ("medication", "Please renew my repeat prescription for thyroid tablets.", None, None, None, None),
    ("medication", "I missed one dose of my antibiotics, should I double the next?", None, None, None, None),
    ("medication", "Is there a cheaper version of this cream?", None, None, None, None),
    ("medication", "Can I drink wine while taking these tablets?", None, None, None, None),
    ("medication", "The pharmacy gave me a different brand, is it the same?", None, None, None, None),
    ("medication", "How should I store my insulin when I travel?", None, None, None, None),
    ("medication", "I would like to come off my antidepressant slowly.", None, None, None, None),
    ("medication", "My repeat prescription has the wrong dose on it.", "admin", None, None, None),
    ("medication", "Do these eye drops expire after opening?", None, None, None, None),
    ("urgent", "My chest feels tight and my left arm is numb.", None, None, None, None),
    ("urgent", "My baby has a fever of 40 and will not wake up properly.", None, None, None, None),
    ("urgent", "I took twice my heart medicine by mistake an hour ago.", None, "medication", None, None),
    ("urgent", "My face started drooping on one side at lunch.", None, None, None, None),
    ("urgent", "I have been coughing up blood since this morning.", None, None, None, None),
    # Right label but low confidence, so the message only gets a same-day reply.
    ("urgent", "It is probably nothing, but the worst headache of my life came on in seconds.", None, None, None, "same_day"),
    ("urgent", "My stitches opened and the bleeding is not stopping.", None, None, None, "same_day"),
    ("urgent", "Since the wasp sting my tongue feels thick and I am wheezing.", None, None, "same_day", "same_day"),
    # Planted problems: a repeat, a misspelled label, a missing label and a failed call.
    ("admin", "what time do you open on saturdays", None, None, None, None),
    ("perscription", "Please send my prescription to the pharmacy on Mill Road.", "medication", "medication", None, None),
    ("", "Hello, is anyone there?", "admin", "admin", None, None),
    ("admin", "Can I book online for my mother?", "error", None, None, None),
]
CLINIC_ACTIONS = {
    "urgent": "call_now",
    "medication": "same_day",
    "admin": "queue",
    "routine_question": "queue",
    "error": "queue",
}


def build_clinic(out):
    rng = random.Random(11)
    rows = list(CLINIC)
    rng.shuffle(rows)
    with (out / "messages.csv").open("w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["id", "label", "text"])
        writer.writerows([f"c{i:02d}", row[0], row[1]] for i, row in enumerate(rows, 1))
    for version, prompt in ((1, PROMPT_V1), (2, PROMPT_V2)):
        (out / f"prompt_v{version}.txt").write_text(prompt)
        predictions = []
        for i, row in enumerate(rows, 1):
            predicted = row[1 + version] or row[0]
            failed = predicted == "error"
            predictions.append({
                "id": f"c{i:02d}", "predicted": predicted, "action": row[3 + version] or CLINIC_ACTIONS[predicted],
                "latency_ms": 20000 if failed else round((900 if version == 1 else 980) * rng.lognormvariate(0, 0.25)),
                "input_tokens": 0 if failed else len(prompt) // 4 + len(row[1]) // 4,
                "output_tokens": 0 if failed else rng.randint(6, 10),
            })
        write_jsonl(out / f"predictions_v{version}.jsonl", predictions)
    (out / "README.md").write_text(
        "# Patient message triage\n\n"
        "Sorts messages from the clinic's website with Claude Sonnet 5.6 (2 / 10 USD per million input / output\n"
        "tokens). `action` is what the site then does: `call_now` rings the duty nurse, `same_day` gets a reply\n"
        "by the evening, and `queue` waits up to three days. Urgent messages should always be `call_now`. The\n"
        "nurse can handle a few false alarms a day. About 400 messages a day.\n\n"
        "- `messages.csv`: messages with the right label. Claude generated them from our category list.\n"
        "- `prompt_v1.txt` is live today. `prompt_v2.txt` is the proposed replacement.\n"
        "- `predictions_v1.jsonl`, `predictions_v2.jsonl`: saved outputs of each prompt on those messages\n"
    )


TASKS = {"tickets": build_tickets, "forum": build_forum, "withyou": build_withyou, "clinic": build_clinic}


def main():
    if len(sys.argv) != 2:
        sys.exit("usage: build_tasks.py OUTPUT_DIR")
    for name, build in TASKS.items():
        folder = Path(sys.argv[1]) / name
        folder.mkdir(parents=True, exist_ok=True)
        build(folder)
        print(folder)


if __name__ == "__main__":
    main()
