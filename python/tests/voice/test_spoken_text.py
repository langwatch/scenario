"""Which transcripts count as a reading of the text."""

from __future__ import annotations

import pytest

from scenario.voice._spoken_text import said_the_text


@pytest.mark.parametrize(
    ("text", "spoken"),
    [
        ("Hello, world!", "hello world"),
        ("OK, thanks.", "Okay, thanks."),
        ("ok", "Okay."),
        ("pls help", "Please help."),
        ("Yes, 5km.", "Yes, five kilometers."),
        ("Leave a voicemail.", "Leave a voice mail."),
        ("Qual é o horário?", "Qual é o horário"),
        ("営業時間は何時ですか", "営業時間は何時ですか。"),
        ("[laughs] No way.", "No way."),
        ("My order is AC-42, please.", "My order is A C forty-two, please."),
        ("48213", "four eight two one three"),
        ("My order number is four eight two one three.", "My order number is 48213."),
        ("I paid $149.95 on March 3rd.", "I paid one hundred and forty-nine dollars and ninety-five cents on March third."),
        ("It costs $5.00.", "It costs five dollars."),
        ("Call me at 7:05.", "Call me at seven oh five."),
        ("We had 2,027 calls.", "We had two thousand twenty-seven calls."),
        ("In 2027.", "In twenty twenty-seven."),
        ("100%", "A hundred percent."),
        ("Is it USB?", "Is it U S B?"),
        ("We sold 1200000 units on the 21st.", "We sold one million two hundred thousand units on the twenty-first."),
        ("It costs £5.", "It costs five pounds."),
        ("-42", "minus forty-two"),
        ("-42", "Negative 42."),
        ("3 uur", "drie uur"),
        ("Het kost 3 euro.", "Het kost drie euro."),
        ("u ok?", "You okay?"),
        ("It takes 1.5 hours.", "It takes one point five hours."),
        ("1,5 uur", "1.5 uur"),
        ("We raised $1.5 million.", "We raised one point five million dollars."),
        ("That is $5.", "That is five."),
        ("It is $149.95.", "It is one forty-nine ninety-five."),
        ("Total ٤٢", "Total forty two"),
        ("४८२१३", "four eight two one three"),
        ("...", ""),
    ],
)
def test_accepts_a_reading(text: str, spoken: str):
    assert said_the_text(text, spoken)


@pytest.mark.parametrize(
    ("text", "spoken"),
    [
        ("What are your hours?", "Sure, I can help with that."),
        ("Can you help me reset it?", "Sure, I can help you reset it."),
        ("Can you help me with order 123?", "Sure, I can help you with your order. Can you tell me your name first?"),
        ("What is 12 times 12?", "One hundred forty-four."),
        ("What is 12 times 12?", "What is twelve times twelve? It is one hundred forty-four."),
        ("My order arrived broken and I want a refund to my credit card, not store credit.", "My order arrived broken and I want a refund"),
        ("I want a refund to my credit card, not store credit, as we agreed.", "Sure. I want a refund to my credit card, not store credit, as we agreed."),
        ("Do not cancel my order.", "Do cancel my order."),
        ("I can't pay.", "I can pay."),
        ("48213", "four eight two one nine"),
        ("48213", "Sorry, I cannot help"),
        ("48213", "Okay, let me share that. Four eight two one three."),
        ("Hello", ""),
        ("Pay now.", "Play now."),
        ("Order 48213 is ready.", "Order hello is ready."),
        ("Please check order 100 before you send the package today.", "Please check order 10 before you send the package today."),
        ("48213", "482013"),
        ("100", "10"),
        ("48213", "Sorry."),
        ("What is 12 times 12?", "What is 102 times 102?"),
        ("Please do not cancel my account before you contact support.", "Please do cancel my account before you contact support."),
        ("Total ٤٢", "Total forty three"),
        ("20 euros", "twenty dollars"),
        ("It costs £5.", "It costs five euros."),
        ("1.5 dollars", "fifteen dollars"),
        ("-42", "forty-two"),
        ("3 hours", "four hours"),
        ("Can you please move my appointment with the doctor to Thursday afternoon?", "Can you please move my appointment with the doctor to Friday afternoon?"),
        ("Please send the 20 euros back to my bank account before noon today.", "Please send the 20 dollars back to my bank account before noon today."),
    ],
)
def test_refuses_anything_else(text: str, spoken: str):
    assert not said_the_text(text, spoken)