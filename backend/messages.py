"""What the person on duty reads. One instruction, Hindi first."""

ALERTS = {
    "lens": ("कैमरे का शीशा धुंधला है। कपड़े से पोंछें।", "Wipe the lens."),
    "wipe_first": ("एक बार शीशा पोंछें। फिर भी सफ़ेद रहे, तो वहाँ जाकर खड़े हों।", "Wipe once. If it stays white, go and stand there."),
    "fog": ("कोहरा है, पोंछने से फ़ायदा नहीं। वहाँ जाकर खड़े हों।", "It is fog, wiping will not help. Go and stand there."),
    "covered": ("कैमरा ढका हुआ है। जाकर हटाएँ।", "The camera is covered. Go and uncover it."),
    "too_dark": ("बहुत अँधेरा है। लाइट जाँचें।", "Too dark to see. Check the light."),
    "offline": ("कैमरे से तस्वीर नहीं आ रही। बिजली और इंटरनेट जाँचें।", "No picture is arriving. Check power and internet."),
    "unclear": ("तस्वीर साफ़ नहीं है। कैमरा जाँचें।", "The view is lost, cause unclear. Check this camera."),
    "cobweb": ("कैमरे पर जाला है। हटाएँ।", "Remove the cobweb from the camera."),
}


def alert(name, action, again=False):
    hindi, english = ALERTS[action]
    return f"{'Still waiting. ' if again else ''}{name}\n{hindi}\n{english}"


def recovered(name, minutes):
    return f"{name}\nफिर से दिख रहा है। {minutes} मिनट तक नहीं दिखा।\nCan see again. Blind for {minutes} min."


def video(name, recovered_pct):
    if recovered_pct is None:
        return f"{name}\nवीडियो साफ़ नहीं हो सका। असली वीडियो देखें।\nThe video could not be enhanced. The original is saved."
    return f"{name}\nउस समय का साफ़ वीडियो तैयार है।\nThe clean video is ready. Roughly {recovered_pct}% of the view could be recovered."
