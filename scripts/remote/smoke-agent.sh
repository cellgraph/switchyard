#!/usr/bin/env bash
# Runs on the agent VM in a Rex block, as an agent would, with the agent's GitHub access.
# Usage: smoke-agent.sh open REPO BRANCH RESULT_FILE | close REPO PR_NUMBER BRANCH CLONE
set -euo pipefail
case $1 in
  open)
    repo=$2 branch=$3 result=$4
    work=$(mktemp -d)
    git clone -q "https://github.com/$repo.git" "$work"
    cd "$work"
    git switch -q -c "$branch"
    date -u >smoke.txt
    git add smoke.txt
    git commit -q -m "test: Switchyard smoke $branch"
    git push -q -u origin "$branch"
    url=$(gh pr create -R "$repo" --base main --head "$branch" --title "Smoke $branch" \
      --body "Opened by the Switchyard smoke test. It closes this PR when it finishes.")
    number=${url##*/}
    gh pr review "$number" -R "$repo" --comment --body "Smoke test review."
    gh api "repos/$repo/commits/$(git rev-parse HEAD)/check-runs" --jq .total_count >/dev/null
    if output=$(git push origin HEAD:main 2>&1); then
      echo "An agent could update main in $repo" >&2
      exit 1
    fi
    # Only a ruleset rejection shows that the ruleset works. A network error or a
    # non-fast-forward rejection would also fail the push.
    grep -q GH013 <<<"$output" ||
      { echo "The push to main failed without a ruleset rejection: $output" >&2; exit 1; }
    echo "$number $(git rev-parse HEAD) $work" >"$result"
    ;;
  close)
    gh pr close "$3" -R "$2"
    git -C "$5" push -q origin --delete "$4"
    ;;
  *) exit 2 ;;
esac
